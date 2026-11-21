import readline from "node:readline";
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import { TestClientConfig } from "../src/test-client/config/TestClientConfig";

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

	const rl = readline.createInterface({
		input: process.stdin,
		output: process.stdout,
	});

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

	let pairingRequested = false;

	const connectToWhatsApp = async (): Promise<void> => {
		const { state, saveCreds } = await useMultiFileAuthState(config.authDir);

		const sock = makeWASocket({
			auth: state,
		});

		sock.ev.on("creds.update", saveCreds);

		sock.ev.on("connection.update", (update) => {
			const { connection, lastDisconnect, qr } = update;

			if (qr && !pairingRequested && !sock.authState.creds.registered) {
				pairingRequested = true;
				setTimeout(async () => {
					try {
						const code = await sock.requestPairingCode(phoneNumber);
						console.log(`\n🔑 Your WhatsApp Pairing Code is: \x1b[1m\x1b[32m${code}\x1b[0m\n`);
						console.log(
							"On your phone, go to WhatsApp > Linked Devices > Link a Device > Link with phone number instead, and enter this code.\n",
						);
					} catch (err) {
						pairingRequested = false;
						const msg = err instanceof Error ? err.message : String(err);
						console.error("Failed to request pairing code:", msg);
					}
				}, 1500);
			}

			if (connection === "open") {
				console.log(`\n✅ Authenticated successfully! Credentials stored in ${config.authDir}`);
				process.exit(0);
			} else if (connection === "close") {
				const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
				const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

				if (shouldReconnect) {
					console.log("Connection closed, reconnecting...");
					connectToWhatsApp().catch((err: unknown) => {
						const msg = err instanceof Error ? err.message : String(err);
						console.error("Reconnection failed:", msg);
						process.exit(1);
					});
				} else {
					console.error("Device logged out. Please re-run login.");
					process.exit(1);
				}
			}
		});
	};

	await connectToWhatsApp();
}

login().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	console.error("Login failed:", message);
	process.exit(1);
});
