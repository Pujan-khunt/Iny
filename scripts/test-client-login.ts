/**
 * Interactive CLI to pair the WhatsApp test-client account (`npm run test-client:login`).
 * Requests a phone-number pairing code via Baileys and persists multi-file credentials
 * into `TestClientConfig.load().authDir` for non-interactive MCP runs.
 */

import readline from "node:readline/promises";
import { Boom } from "@hapi/boom";
import makeWASocket, {
	type ConnectionState,
	DisconnectReason,
	type WASocket,
	fetchLatestWaWebVersion,
	useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { suppressLibsignalLogs } from "../src/adapters/outbound/whatsapp/suppressLibsignalLogs";
import {
	TestClientConfig,
	type TestClientConfigValues,
} from "../src/test-client/config/TestClientConfig";

const MAX_RECONNECT_ATTEMPTS = 5;
const RESTART_RECONNECT_DELAY_MS = 500;
const ERROR_RECONNECT_DELAY_MS = 2_000;
const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;

interface PairingRuntime {
	activeSocket: WASocket | null;
	reconnectTimer: ReturnType<typeof setTimeout> | null;
	isShuttingDown: boolean;
	readonly cleanup: () => void;
}

function validatePhoneDigits(digits: string): string {
	if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) {
		throw new Error(
			`Invalid phone number: expected ${MIN_PHONE_DIGITS} to ${MAX_PHONE_DIGITS} digits including country code.`,
		);
	}
	return digits;
}

async function resolvePhoneNumber(): Promise<string> {
	const envPhone = process.env.TEST_CLIENT_PHONE_NUMBER?.replace(/\D/g, "") ?? "";
	if (envPhone.length > 0) {
		return validatePhoneDigits(envPhone);
	}

	if (!process.stdin.isTTY) {
		throw new Error(
			"MISSING_PHONE: TEST_CLIENT_PHONE_NUMBER must be set in .env when running non-interactively",
		);
	}

	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = await rl.question(
			"Enter your WhatsApp phone number with country code (e.g. 919876543210): ",
		);
		return validatePhoneDigits(answer.replace(/\D/g, ""));
	} finally {
		rl.close();
	}
}

function scheduleReconnect(
	runtime: PairingRuntime,
	config: TestClientConfigValues,
	phoneNumber: string,
	nextAttempt: number,
	delayMs: number,
): void {
	if (runtime.isShuttingDown) {
		return;
	}
	if (runtime.reconnectTimer !== null) {
		clearTimeout(runtime.reconnectTimer);
	}
	runtime.reconnectTimer = setTimeout(() => {
		runtime.reconnectTimer = null;
		if (runtime.isShuttingDown) {
			return;
		}
		void startPairingSocket(runtime, config, phoneNumber, nextAttempt).catch((err: unknown) => {
			console.error("Reconnect failed:", err instanceof Error ? err.message : String(err));
			runtime.cleanup();
			process.exit(1);
		});
	}, delayMs);
}

async function handlePairingUpdate(
	update: Partial<ConnectionState>,
	sock: WASocket,
	saveCreds: () => Promise<void>,
	runtime: PairingRuntime,
	config: TestClientConfigValues,
	phoneNumber: string,
	pairingState: { requested: boolean },
	retryAttempt: number,
): Promise<void> {
	if (runtime.isShuttingDown || runtime.activeSocket !== sock) {
		return;
	}

	const { connection, lastDisconnect, qr } = update;

	if (qr && !pairingState.requested && !sock.authState.creds.registered) {
		pairingState.requested = true;
		try {
			const code = await sock.requestPairingCode(phoneNumber);
			console.log(`\n🔑 Your WhatsApp Pairing Code is: \x1b[1m\x1b[32m${code}\x1b[0m\n`);
			console.log(
				"On your phone, go to WhatsApp > Linked Devices > Link a Device > Link with phone number instead, and enter this code.\n",
			);
		} catch (err) {
			pairingState.requested = false;
			const msg = err instanceof Error ? err.message : String(err);
			console.error("Failed to request pairing code:", msg);
		}
	}

	if (connection === "open") {
		runtime.isShuttingDown = true;
		await saveCreds();
		console.log(`\n✅ Authenticated successfully! Credentials stored in ${config.authDir}`);
		runtime.cleanup();
		process.exit(0);
	}

	if (connection === "close") {
		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const reason =
			lastDisconnect?.error instanceof Error ? lastDisconnect.error.message : "unknown";

		if (statusCode === DisconnectReason.loggedOut) {
			console.error(`Device logged out (401). Clear ${config.authDir} and re-run login.`);
			runtime.cleanup();
			process.exit(1);
		}

		if (statusCode === DisconnectReason.restartRequired) {
			console.log("WhatsApp requested restart (515) after pairing, reconnecting...");
			scheduleReconnect(runtime, config, phoneNumber, 0, RESTART_RECONNECT_DELAY_MS);
			return;
		}

		if (retryAttempt >= MAX_RECONNECT_ATTEMPTS) {
			console.error(
				`Connection closed (status=${statusCode ?? "unknown"}, reason=${reason}). Max reconnect attempts reached.`,
			);
			runtime.cleanup();
			process.exit(1);
		}

		console.log(
			`Connection closed (status=${statusCode ?? "unknown"}, reason=${reason}), reconnecting (attempt ${retryAttempt + 1}/${MAX_RECONNECT_ATTEMPTS})...`,
		);
		scheduleReconnect(runtime, config, phoneNumber, retryAttempt + 1, ERROR_RECONNECT_DELAY_MS);
	}
}

async function startPairingSocket(
	runtime: PairingRuntime,
	config: TestClientConfigValues,
	phoneNumber: string,
	retryAttempt = 0,
): Promise<void> {
	if (runtime.isShuttingDown) {
		return;
	}

	const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
	const { version, isLatest, error } = await fetchLatestWaWebVersion();
	if (runtime.isShuttingDown) {
		return;
	}
	if (!isLatest) {
		console.warn("Could not fetch latest WhatsApp Web version; using bundled default", error ?? "");
	}

	const previousSocket = runtime.activeSocket;
	const sock = makeWASocket({
		version,
		auth: state,
		logger: pino({ level: "silent" }),
	});
	runtime.activeSocket = sock;
	previousSocket?.end(undefined);

	const pairingState = { requested: false };
	sock.ev.process(async (events) => {
		if (events["creds.update"]) {
			await saveCreds();
		}
		if (events["connection.update"]) {
			await handlePairingUpdate(
				events["connection.update"],
				sock,
				saveCreds,
				runtime,
				config,
				phoneNumber,
				pairingState,
				retryAttempt,
			);
		}
	});
}

async function login(): Promise<void> {
	suppressLibsignalLogs();
	const config = TestClientConfig.load();
	console.log("Starting WhatsApp test client authentication...");
	console.log(`Credentials directory: ${config.authDir}`);

	const initialAuth = await useMultiFileAuthState(config.authDir);
	let phoneNumber = "";

	if (initialAuth.state.creds.registered) {
		console.log("Existing credentials found. Verifying connection...");
	} else {
		phoneNumber = await resolvePhoneNumber();
		console.log(`Pairing with phone number: ${phoneNumber}`);
	}

	const onSignal = (): void => {
		runtime.cleanup();
		process.exit(0);
	};

	const runtime: PairingRuntime = {
		activeSocket: null,
		reconnectTimer: null,
		isShuttingDown: false,
		cleanup: () => {
			runtime.isShuttingDown = true;
			process.off("SIGINT", onSignal);
			process.off("SIGTERM", onSignal);
			if (runtime.reconnectTimer !== null) {
				clearTimeout(runtime.reconnectTimer);
				runtime.reconnectTimer = null;
			}
			if (runtime.activeSocket !== null) {
				runtime.activeSocket.end(undefined);
				runtime.activeSocket = null;
			}
		},
	};

	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	await startPairingSocket(runtime, config, phoneNumber);
}

if (require.main === module) {
	void login().catch((err: unknown) => {
		const message = err instanceof Error ? err.message : String(err);
		console.error("Login failed:", message);
		process.exit(1);
	});
}
