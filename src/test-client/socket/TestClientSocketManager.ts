import fs from "fs";
import path from "path";
import makeWASocket, {
	useMultiFileAuthState,
	DisconnectReason,
	WASocket,
	proto,
} from "@whiskeysockets/baileys";
import { Logger } from "pino";
import { Boom } from "@hapi/boom";
import { TestClientConfigValues } from "../config/TestClientConfig";

export interface ConnectionStatus {
	isConnected: boolean;
	phoneNumber?: string;
	targetBotJid: string;
	targetGroupJid: string;
	authDir: string;
	logFile: string;
	uptimeSeconds: number;
}

export class TestClientSocketManager {
	private socket: WASocket | null = null;
	private isConnected: boolean = false;
	private readonly startTime: number = Date.now();
	private readonly onMessageHandlers: Array<(msg: proto.IWebMessageInfo) => void> = [];

	constructor(
		private readonly config: TestClientConfigValues,
		private readonly logger: Logger,
	) {}

	public hasCredentials(): boolean {
		return fs.existsSync(path.join(this.config.authDir, "creds.json"));
	}

	public onMessage(handler: (msg: proto.IWebMessageInfo) => void): void {
		this.onMessageHandlers.push(handler);
	}

	public async connect(): Promise<WASocket> {
		if (this.socket && this.isConnected) return this.socket;

		const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);
		this.socket = makeWASocket({
			auth: state,
			logger: this.logger as unknown as undefined,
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
				this.logger.info("Test WhatsApp client connected successfully");
			} else if (connection === "close") {
				this.isConnected = false;
				this.handleDisconnect(lastDisconnect);
			}
		});

		this.socket.ev.on("messages.upsert", (upsert) => {
			for (const msg of upsert.messages) {
				for (const handler of this.onMessageHandlers) {
					handler(msg);
				}
			}
		});
	}

	private handleDisconnect(lastDisconnect: { error?: Error; date?: Date } | undefined): void {
		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
		this.logger.warn({ statusCode, shouldReconnect }, "Test WhatsApp socket disconnected");
		if (shouldReconnect) {
			setTimeout(() => this.connect(), 2000);
		}
	}

	public getSocket(): WASocket {
		if (!this.socket) {
			throw new Error("SOCKET_NOT_INITIALIZED: Connect must be called first");
		}
		return this.socket;
	}

	public getStatus(): ConnectionStatus {
		return {
			isConnected: this.isConnected,
			targetBotJid: this.config.botJid,
			targetGroupJid: this.config.testGroupJid,
			authDir: this.config.authDir,
			logFile: this.config.logFile,
			uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
		};
	}
}
