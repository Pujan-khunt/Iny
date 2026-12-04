import fs from "fs";
import path from "path";
import makeWASocket, {
	useMultiFileAuthState,
	DisconnectReason,
	WASocket,
	proto,
	fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";
import { Logger } from "pino";
import { Boom } from "@hapi/boom";
import { TestClientConfigValues } from "../config/TestClientConfig";
import { ConnectionStatus } from "./types";
import { extractPhoneNumber } from "./phoneUtils";

/**
 * Manages the Baileys WebSocket lifecycle, authentication, and reconnection for testing.
 */
export class TestClientSocketManager {
	private socket: WASocket | null = null;
	private isConnected: boolean = false;
	private reconnectAttempts: number = 0;
	private readonly startTime: number = Date.now();
	private readonly onMessageHandlers: Array<(msg: proto.IWebMessageInfo) => void> = [];

	/**
	 * Creates a new TestClientSocketManager.
	 *
	 * @param config Validated test client configuration.
	 * @param logger Synchronous Pino logger instance for test client events.
	 */
	constructor(
		private readonly config: TestClientConfigValues,
		private readonly logger: Logger,
	) {}

	/**
	 * Checks if valid credentials exist on the host filesystem.
	 *
	 * @returns True if creds.json exists in authDir.
	 */
	public hasCredentials(): boolean {
		return fs.existsSync(path.join(this.config.authDir, "creds.json"));
	}

	/**
	 * Registers an incoming message listener for socket updates.
	 *
	 * @param handler Callback invoked when a message is received.
	 */
	public onMessage(handler: (msg: proto.IWebMessageInfo) => void): void {
		this.onMessageHandlers.push(handler);
	}

	/**
	 * Establishes a connection to WhatsApp using stored auth credentials.
	 *
	 * @returns Active Baileys WASocket instance.
	 */
	public async connect(): Promise<WASocket> {
		if (this.socket && this.isConnected) return this.socket;

		const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);
		const { version, isLatest, error } = await fetchLatestWaWebVersion();
		if (!isLatest) {
			this.logger.warn(
				{ err: error instanceof Error ? error.message : String(error) },
				"Could not fetch latest WhatsApp Web version; using bundled default",
			);
		}
		this.socket = makeWASocket({
			version,
			auth: state,
			logger: this.logger as unknown as Parameters<typeof makeWASocket>[0]["logger"],
		});

		this.registerSocketEvents(saveCreds);
		return this.socket;
	}

	private registerSocketEvents(saveCreds: () => Promise<void>): void {
		if (!this.socket) return;

		this.socket.ev.on("creds.update", saveCreds);
		this.socket.ev.on("connection.update", (update) => {
			const { connection, lastDisconnect } = update;
			if (connection === "open") {
				this.isConnected = true;
				this.reconnectAttempts = 0;
				this.logger.info("Test WhatsApp client connected successfully");
			} else if (connection === "close") {
				this.isConnected = false;
				this.handleDisconnect(lastDisconnect);
			}
		});

		this.socket.ev.on("messages.upsert", (upsert) => {
			for (const msg of upsert.messages) {
				for (const handler of this.onMessageHandlers) handler(msg);
			}
		});
	}

	private handleDisconnect(lastDisconnect: { error?: Error; date?: Date } | undefined): void {
		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
		if (shouldReconnect) {
			const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 10000);
			this.reconnectAttempts += 1;
			this.logger.warn(
				{ statusCode, delay, attempt: this.reconnectAttempts },
				"Test WhatsApp socket disconnected, scheduling reconnect",
			);
			setTimeout(() => {
				this.connect().catch((err: unknown) => {
					this.logger.error(
						{ err: err instanceof Error ? err.message : String(err) },
						"Automatic reconnect failed",
					);
				});
			}, delay);
		} else {
			this.logger.warn({ statusCode }, "Test WhatsApp logged out, manual re-login required");
		}
	}

	/**
	 * Retrieves the active Baileys socket.
	 *
	 * @returns Connected WASocket instance.
	 * @throws Error if unauthenticated or socket not yet initialized.
	 */
	public getSocket(): WASocket {
		if (this.socket) return this.socket;
		if (!this.hasCredentials()) {
			throw new Error(
				'UNAUTHENTICATED: No WhatsApp credentials found. Please run "npm run test-client:login" to pair the test client.',
			);
		}
		throw new Error("SOCKET_NOT_INITIALIZED: Connect must be called first");
	}

	/**
	 * Retrieves connection and operational status metadata.
	 *
	 * @returns Full ConnectionStatus record.
	 */
	public getStatus(): ConnectionStatus {
		return {
			isConnected: this.isConnected,
			phoneNumber: extractPhoneNumber(this.socket, this.config.authDir),
			targetBotJid: this.config.botJid,
			targetGroupJid: this.config.testGroupJid,
			authDir: this.config.authDir,
			logFile: this.config.logFile,
			uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
		};
	}
}
