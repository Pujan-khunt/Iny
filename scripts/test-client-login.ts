import readline from "node:readline";
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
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

function handlePairingUpdate(
	update: any,
	sock: any,
	phoneNumber: string,
	authDir: string,
	pairingState: { requested: boolean },
): void {
	const { connection, lastDisconnect, qr } = update;

	if (qr && !pairingState.requested && !sock.authState.creds.registered) {
		pairingState.requested = true;
		setTimeout(async () => {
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
		}, 1500);
	}

	if (connection === "open") {
		console.log(`\n✅ Authenticated successfully! Credentials stored in ${authDir}`);
		process.exit(0);
	} else if (connection === "close") {
		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		if (statusCode !== DisconnectReason.loggedOut) {
			console.log("Connection closed, reconnecting...");
		} else {
			console.error("Device logged out. Please re-run login.");
			process.exit(1);
		}
	}
}

async function startPairingSocket(
	config: TestClientConfigValues,
	phoneNumber: string,
): Promise<void> {
	const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
	const sock = makeWASocket({
		auth: state,
		logger: pino({ level: "warn" }),
	});

	const pairingState = { requested: false };
	sock.ev.on("creds.update", saveCreds);
	sock.ev.on("connection.update", (update) => {
		handlePairingUpdate(update, sock, phoneNumber, config.authDir, pairingState);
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
