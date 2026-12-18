/**
 * Manages the Baileys WebSocket lifecycle for the WhatsApp test client: multi-file auth state,
 * WA Web version negotiation, reconnect policy, clean teardown, status snapshots, and message fan-out.
 */

import fs from "node:fs";
import path from "node:path";
import type { Boom } from "@hapi/boom";
import makeWASocket, {
	DisconnectReason,
	fetchLatestWaWebVersion,
	type proto,
	useMultiFileAuthState,
	type WASocket,
} from "@whiskeysockets/baileys";
import pino, { type Logger } from "pino";
import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";
import type { TestClientConfig } from "../config/TestClientConfig";
import { SessionAuthLock } from "./SessionAuthLock";

const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 10_000;

interface TerminalDisconnectPolicy {
	readonly level: "warn" | "error";
	readonly logMessage: string;
	readonly statusError: string;
}

const TERMINAL_DISCONNECT_POLICIES: Readonly<Record<number, TerminalDisconnectPolicy>> = {
	[DisconnectReason.loggedOut]: {
		level: "warn",
		logMessage: "Test WhatsApp logged out, manual re-login required",
		statusError: "LOGGED_OUT: Test WhatsApp logged out, manual re-login required",
	},
	[DisconnectReason.badSession]: {
		level: "error",
		logMessage: "Test WhatsApp session corrupted (badSession), manual re-login required",
		statusError:
			"BAD_SESSION: Test WhatsApp session corrupted (badSession), manual re-login required",
	},
	[DisconnectReason.connectionReplaced]: {
		level: "error",
		logMessage: "Test WhatsApp connection replaced by another session (440). Stopping reconnects.",
		statusError:
			"CONNECTION_REPLACED: WhatsApp connection replaced by another session. Close the other client and restart this MCP server.",
	},
	[DisconnectReason.forbidden]: {
		level: "error",
		logMessage: "Test WhatsApp connection forbidden (403). Stopping reconnects.",
		statusError: "FORBIDDEN: WhatsApp connection forbidden.",
	},
	[DisconnectReason.multideviceMismatch]: {
		level: "error",
		logMessage: "Test WhatsApp multi-device mismatch (411). Stopping reconnects.",
		statusError: "MULTIDEVICE_MISMATCH: WhatsApp multi-device mismatch, manual re-login required.",
	},
};

export interface ConnectionStatus {
	readonly isConnected: boolean;
	readonly phoneNumber?: string;
	readonly targetBotJid: string;
	readonly targetGroupJid: string | null;
	readonly authDir: string;
	readonly logFile: string;
	readonly uptimeSeconds: number;
	readonly lastError?: string;
}

function resolvePhoneNumber(socket: WASocket | null, authDir: string): string | undefined {
	const liveUserId = socket?.user?.id;
	if (typeof liveUserId === "string") {
		const livePhone = WhatsAppJid.toPhoneNumber(liveUserId);
		if (livePhone !== null) {
			return livePhone;
		}
	}

	try {
		const credsPath = path.join(authDir, "creds.json");
		if (!fs.existsSync(credsPath)) {
			return undefined;
		}
		const parsed = JSON.parse(fs.readFileSync(credsPath, "utf-8")) as {
			me?: { id?: unknown };
		};
		if (typeof parsed.me?.id === "string") {
			return WhatsAppJid.toPhoneNumber(parsed.me.id) ?? undefined;
		}
	} catch {
		// Status snapshots must stay non-throwing even if creds.json is partially written or corrupt.
	}

	return undefined;
}

/** Coordinates Baileys socket lifecycle, reconnection, and incoming message distribution. */
export class TestClientSocketManager {
	private socket: WASocket | null = null;
	private isConnected = false;
	private isShuttingDown = false;
	private reconnectAttempts = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private lastError: string | undefined = undefined;
	private readonly sessionLock: SessionAuthLock;
	private readonly startTime = Date.now();
	private readonly onMessageHandlers: Array<(msg: proto.IWebMessageInfo) => void> = [];

	constructor(
		private readonly config: TestClientConfig,
		private readonly logger: Logger,
	) {
		this.sessionLock = new SessionAuthLock(config.authDir);
	}

	/** Returns `true` when Baileys multi-file credentials exist in `authDir`. */
	public hasCredentials(): boolean {
		return fs.existsSync(path.join(this.config.authDir, "creds.json"));
	}

	/** Subscribes a listener to incoming `messages.upsert` stanzas and returns an unsubscribe callback. */
	public onMessage(handler: (msg: proto.IWebMessageInfo) => void): () => void {
		this.onMessageHandlers.push(handler);
		return () => {
			const index = this.onMessageHandlers.indexOf(handler);
			if (index !== -1) {
				this.onMessageHandlers.splice(index, 1);
			}
		};
	}

	/** Negotiates WA Web version, opens a `WASocket`, and wires credential and event handlers. */
	public async connect(): Promise<void> {
		if (this.socket && this.isConnected) {
			return;
		}

		const lock = this.sessionLock.acquire();
		if (!lock.acquired) {
			const pidSuffix = lock.ownerPid !== null ? ` (PID ${lock.ownerPid})` : "";
			this.lastError = `SESSION_LOCKED: Another WhatsApp test client process${pidSuffix} already owns ${this.config.authDir}. Close the other client or workspace session to use this MCP.`;
			this.logger.warn({ authDir: this.config.authDir, ownerPid: lock.ownerPid }, this.lastError);
			return;
		}

		this.isShuttingDown = false;
		this.lastError = undefined;
		this.clearReconnectTimer();

		try {
			const { state, saveCreds } = await useMultiFileAuthState(this.config.authDir);
			if (this.isShuttingDown) {
				this.sessionLock.release();
				return;
			}

			const { version, isLatest, error } = await fetchLatestWaWebVersion();
			if (this.isShuttingDown) {
				this.sessionLock.release();
				return;
			}
			if (!isLatest) {
				this.logger.warn(
					{ err: error instanceof Error ? error.message : String(error) },
					"Could not fetch latest WhatsApp Web version; using bundled default",
				);
			}

			const sock = makeWASocket({
				version,
				auth: state,
				// Silence Baileys' verbose internal logs; lifecycle transitions are logged explicitly via this.logger.
				logger: pino({ level: "silent" }),
			});

			const previousSocket = this.socket;
			this.socket = sock;
			this.isConnected = false;
			previousSocket?.end(undefined);

			this.registerSocketEvents(sock, saveCreds);
		} catch (err: unknown) {
			this.sessionLock.release();
			throw err;
		}
	}

	/** Closes the active socket, cancels any pending reconnect timer, and releases the session lock. */
	public disconnect(): void {
		this.isShuttingDown = true;
		this.isConnected = false;
		this.clearReconnectTimer();
		this.sessionLock.release();

		if (this.socket !== null) {
			const active = this.socket;
			this.socket = null;
			active.end(undefined);
		}
	}

	/** Returns the active `WASocket` or throws a contextual error when unauthenticated, locked, or disconnected. */
	public getSocket(): WASocket {
		if (this.socket) {
			return this.socket;
		}
		if (this.lastError !== undefined) {
			throw new Error(this.lastError);
		}
		if (!this.hasCredentials()) {
			throw new Error(
				'UNAUTHENTICATED: No WhatsApp credentials found. Please run "npm run test-client:login" to pair the test client.',
			);
		}
		throw new Error("SOCKET_NOT_INITIALIZED: Connect must be called first");
	}

	/** Returns a snapshot of connection state, identity, targets, and uptime. */
	public getStatus(): ConnectionStatus {
		return {
			isConnected: this.isConnected,
			phoneNumber: resolvePhoneNumber(this.socket, this.config.authDir),
			targetBotJid: this.config.botJid,
			targetGroupJid: this.config.testGroupJid,
			authDir: this.config.authDir,
			logFile: this.config.logFile,
			uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
			...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
		};
	}

	private registerSocketEvents(sock: WASocket, saveCreds: () => Promise<void>): void {
		sock.ev.on("creds.update", () => {
			if (this.socket !== sock) {
				return;
			}
			void saveCreds().catch((err: unknown) => {
				this.logger.error(
					{ err: err instanceof Error ? err.message : String(err) },
					"Failed to save WhatsApp test client credentials",
				);
			});
		});

		sock.ev.on("connection.update", (update) => {
			if (this.socket !== sock) {
				return;
			}
			const { connection, lastDisconnect } = update;
			if (connection === "open") {
				this.isConnected = true;
				this.lastError = undefined;
				this.reconnectAttempts = 0;
				this.logger.info("Test WhatsApp client connected successfully");
			} else if (connection === "close") {
				this.isConnected = false;
				this.handleDisconnect(lastDisconnect);
			}
		});

		sock.ev.on("messages.upsert", (upsert) => {
			if (this.socket !== sock) {
				return;
			}
			for (const msg of upsert.messages) {
				for (const handler of [...this.onMessageHandlers]) {
					try {
						handler(msg);
					} catch (err: unknown) {
						this.logger.error(
							{ err: err instanceof Error ? err.message : String(err) },
							"Message handler failed in TestClientSocketManager",
						);
					}
				}
			}
		});
	}

	private handleDisconnect(lastDisconnect: { error?: Error; date?: Date } | undefined): void {
		if (this.isShuttingDown) {
			return;
		}

		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const terminalPolicy =
			statusCode !== undefined ? TERMINAL_DISCONNECT_POLICIES[statusCode] : undefined;

		if (terminalPolicy) {
			this.socket = null;
			this.lastError = terminalPolicy.statusError;
			this.sessionLock.release();
			this.logger[terminalPolicy.level]({ statusCode }, terminalPolicy.logMessage);
			return;
		}

		if (statusCode === DisconnectReason.restartRequired) {
			this.logger.info(
				{ statusCode },
				"WhatsApp requested restart (515), reconnecting immediately",
			);
			this.scheduleReconnect(0);
			return;
		}

		const delayMs = Math.min(
			INITIAL_RECONNECT_DELAY_MS * 2 ** this.reconnectAttempts,
			MAX_RECONNECT_DELAY_MS,
		);
		this.reconnectAttempts += 1;
		this.logger.warn(
			{ statusCode, delayMs, attempt: this.reconnectAttempts },
			"Test WhatsApp socket disconnected, scheduling reconnect",
		);
		this.scheduleReconnect(delayMs);
	}

	private scheduleReconnect(delayMs: number): void {
		this.clearReconnectTimer();
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			if (this.isShuttingDown) {
				return;
			}
			void this.connect().catch((err: unknown) => {
				this.logger.error(
					{ err: err instanceof Error ? err.message : String(err) },
					"Automatic reconnect failed",
				);
			});
		}, delayMs);
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}
}
