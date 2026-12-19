/**
 * Interactive CLI to pair the WhatsApp test-client account (`npm run test-client:pair`)
 * using Baileys' SQLite auth store.
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import type { Boom } from "@hapi/boom";
import makeWASocket, {
	DisconnectReason,
	fetchLatestWaWebVersion,
	useSqliteAuthState,
	type WASocket,
} from "@whiskeysockets/baileys";
import pino from "pino";
import { suppressLibsignalLogs } from "../../../../src/adapters/outbound/whatsapp/suppressLibsignalLogs";
import { resolveAuthDbPath } from "./config";

const MIN_PHONE_DIGITS = 7;
const MAX_PHONE_DIGITS = 15;
const RESTART_DELAY_MS = 500;

function validatePhone(digits: string): string {
	if (digits.length < MIN_PHONE_DIGITS || digits.length > MAX_PHONE_DIGITS) {
		throw new Error(
			`Invalid phone number: expected ${MIN_PHONE_DIGITS} to ${MAX_PHONE_DIGITS} digits including country code.`,
		);
	}
	return digits;
}

async function resolvePhoneNumber(): Promise<string> {
	const fromEnv = process.env.TEST_CLIENT_PHONE_NUMBER?.replace(/\D/g, "") ?? "";
	if (fromEnv.length > 0) {
		return validatePhone(fromEnv);
	}
	if (!process.stdin.isTTY) {
		throw new Error("TEST_CLIENT_PHONE_NUMBER must be set in .env when running non-interactively");
	}

	const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
	try {
		const answer = await rl.question(
			"Enter your WhatsApp phone number with country code (e.g. 919876543210): ",
		);
		return validatePhone(answer.replace(/\D/g, ""));
	} finally {
		rl.close();
	}
}

async function main(): Promise<void> {
	suppressLibsignalLogs();
	const authDbPath = resolveAuthDbPath();
	fs.mkdirSync(path.dirname(authDbPath), { recursive: true });
	console.log(`WhatsApp test-client auth database: ${authDbPath}`);

	let activeSocket: WASocket | null = null;
	let closeAuth: (() => void) | null = null;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let shuttingDown = false;
	let phoneNumber = "";
	let restarted = false;

	const cleanup = (): void => {
		shuttingDown = true;
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		if (reconnectTimer !== null) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
		activeSocket?.end(undefined);
		activeSocket = null;
		try {
			closeAuth?.();
		} catch {
			// Ignore SQLite close errors during shutdown.
		}
		closeAuth = null;
	};

	const onSignal = (): void => {
		cleanup();
		process.exit(0);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);

	const connectSocket = async (): Promise<void> => {
		if (shuttingDown) return;

		activeSocket?.end(undefined);
		activeSocket = null;
		try {
			closeAuth?.();
		} catch {
			// Ignore SQLite close errors before reopening.
		}
		closeAuth = null;

		const { state, saveCreds, close } = await useSqliteAuthState({
			dbPath: authDbPath,
			driver: "node:sqlite",
		});
		closeAuth = close;

		if (!state.creds.registered && phoneNumber === "") {
			phoneNumber = await resolvePhoneNumber();
			console.log(`Pairing with phone number: ${phoneNumber}`);
		} else if (state.creds.registered && !restarted) {
			console.log("Existing credentials found. Verifying connection...");
		}

		const { version } = await fetchLatestWaWebVersion();
		if (shuttingDown) return;

		const sock = makeWASocket({
			version,
			auth: state,
			logger: pino({ level: "silent" }),
		});
		activeSocket = sock;
		let pairingRequested = false;

		sock.ev.on("creds.update", () => {
			if (activeSocket === sock) {
				void saveCreds().catch((err: unknown) => {
					console.error("Failed to save creds:", err instanceof Error ? err.message : String(err));
				});
			}
		});

		sock.ev.on("connection.update", async (update) => {
			if (shuttingDown || activeSocket !== sock) return;
			const { connection, lastDisconnect, qr } = update;

			if (qr && !pairingRequested && !sock.authState.creds.registered) {
				pairingRequested = true;
				try {
					const code = await sock.requestPairingCode(phoneNumber);
					console.log(`\nYour WhatsApp Pairing Code is: \x1b[1m\x1b[32m${code}\x1b[0m\n`);
					console.log(
						"On your phone: WhatsApp > Linked Devices > Link a Device > Link with phone number instead.\n",
					);
				} catch (err) {
					pairingRequested = false;
					console.error(
						"Failed to request pairing code:",
						err instanceof Error ? err.message : String(err),
					);
				}
			}

			if (connection === "open") {
				await saveCreds();
				console.log(`\nAuthenticated successfully! Credentials stored in ${authDbPath}`);
				cleanup();
				process.exit(0);
			}

			if (connection === "close") {
				const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
				if (statusCode === DisconnectReason.restartRequired && !restarted) {
					restarted = true;
					console.log("WhatsApp requested restart (515) after pairing, reconnecting...");
					reconnectTimer = setTimeout(() => {
						reconnectTimer = null;
						void connectSocket().catch((err: unknown) => {
							console.error("Reconnect failed:", err instanceof Error ? err.message : String(err));
							cleanup();
							process.exit(1);
						});
					}, RESTART_DELAY_MS);
					return;
				}
				if (statusCode === DisconnectReason.loggedOut) {
					console.error(`Device logged out (401). Delete ${authDbPath} and re-run pairing.`);
				} else {
					const reason =
						lastDisconnect?.error instanceof Error ? lastDisconnect.error.message : "unknown";
					console.error(`Connection closed (status=${statusCode ?? "unknown"}, reason=${reason}).`);
				}
				cleanup();
				process.exit(1);
			}
		});
	};

	await connectSocket();
}

void main().catch((err: unknown) => {
	console.error("Pairing failed:", err instanceof Error ? err.message : String(err));
	process.exit(1);
});
