import readline from "node:readline";
import makeWASocket, {
	useMultiFileAuthState,
	DisconnectReason,
	fetchLatestWaWebVersion,
	WASocket,
	ConnectionState,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import pino from "pino";
import {
	TestClientConfig,
	TestClientConfigValues,
} from "../src/test-client/config/TestClientConfig";

async function resolvePhoneNumber(): Promise<string> {
	const envPhone = process.env.TEST_CLIENT_PHONE_NUMBER;
	if (envPhone && envPhone.replace(/\D/g, "").length > 0) {
		return envPhone.replace(/\D/g, "");
	}

	if (!process.stdin.isTTY) {
		throw new Error(
			"MISSING_PHONE: TEST_CLIENT_PHONE_NUMBER must be set in .env when running non-interactively",
		);
	}

	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	return new Promise((resolve) => {
		rl.question(
			"Enter your WhatsApp phone number with country code (e.g. 919876543210): ",
			(answer) => {
				rl.close();
				const clean = answer.replace(/\D/g, "");
				if (!clean) {
					console.error("Invalid phone number provided.");
					process.exit(1);
				}
				resolve(clean);
			},
		);
	});
}

const MAX_RECONNECT_ATTEMPTS = 5;

function scheduleReconnect(
	config: TestClientConfigValues,
	phoneNumber: string,
	nextAttempt: number,
	delayMs: number,
): void {
	setTimeout(() => {
		startPairingSocket(config, phoneNumber, nextAttempt).catch((err: unknown) => {
			console.error("Reconnect failed:", err instanceof Error ? err.message : String(err));
			process.exit(1);
		});
	}, delayMs);
}

async function handlePairingUpdate(
	update: Partial<ConnectionState>,
	sock: WASocket,
	config: TestClientConfigValues,
	phoneNumber: string,
	pairingState: { requested: boolean },
	retryAttempt: number,
): Promise<void> {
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
		console.log(`\n✅ Authenticated successfully! Credentials stored in ${config.authDir}`);
		process.exit(0);
	} else if (connection === "close") {
		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const reason =
			lastDisconnect?.error instanceof Error ? lastDisconnect.error.message : "unknown";

		if (statusCode === DisconnectReason.loggedOut) {
			console.error(`Device logged out (401). Clear ${config.authDir} and re-run login.`);
			process.exit(1);
		}

		if (statusCode === DisconnectReason.restartRequired) {
			console.log("WhatsApp requested restart (515) after pairing, reconnecting...");
			scheduleReconnect(config, phoneNumber, 0, 500);
			return;
		}

		if (retryAttempt >= MAX_RECONNECT_ATTEMPTS) {
			console.error(
				`Connection closed (status=${statusCode ?? "unknown"}, reason=${reason}). Max reconnect attempts reached.`,
			);
			process.exit(1);
		}

		console.log(
			`Connection closed (status=${statusCode ?? "unknown"}, reason=${reason}), reconnecting (attempt ${retryAttempt + 1}/${MAX_RECONNECT_ATTEMPTS})...`,
		);
		scheduleReconnect(config, phoneNumber, retryAttempt + 1, 2000);
	}
}

async function startPairingSocket(
	config: TestClientConfigValues,
	phoneNumber: string,
	retryAttempt = 0,
): Promise<void> {
	const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
	const { version, isLatest, error } = await fetchLatestWaWebVersion();
	if (!isLatest) {
		console.warn("Could not fetch latest WhatsApp Web version; using bundled default", error ?? "");
	}

	const sock = makeWASocket({
		version,
		auth: state,
		logger: pino({ level: "warn" }),
	});

	const pairingState = { requested: false };
	sock.ev.process(async (events) => {
		if (events["creds.update"]) {
			await saveCreds();
		}
		if (events["connection.update"]) {
			await handlePairingUpdate(
				events["connection.update"],
				sock,
				config,
				phoneNumber,
				pairingState,
				retryAttempt,
			);
		}
	});
}

async function login(): Promise<void> {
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

	await startPairingSocket(config, phoneNumber);
}

login().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	console.error("Login failed:", message);
	process.exit(1);
});
