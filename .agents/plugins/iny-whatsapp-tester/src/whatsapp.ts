/**
 * WhatsApp test-client transport, SQLite auth lifecycle, reply/reaction tracking, and message buffer.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { Boom } from "@hapi/boom";
import makeWASocket, {
	type AnyMessageContent,
	DisconnectReason,
	fetchLatestWaWebVersion,
	normalizeMessageContent,
	type proto,
	useSqliteAuthState,
	type WASocket,
} from "@whiskeysockets/baileys";
import pino, { type Logger } from "pino";
import { WhatsAppJid } from "../../../../src/adapters/common/whatsapp/WhatsAppJid";
import type { TestClientConfig } from "./config";

export const MAX_BUFFER_CAPACITY = 50;
const CLOCK_SKEW_TOLERANCE_SECONDS = 2;
const INITIAL_RECONNECT_DELAY_MS = 1_000;
const MAX_RECONNECT_DELAY_MS = 10_000;

const SUPPORTED_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".webp": "image/webp",
};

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

export interface AwaitReplyOptions {
	readonly sentMessageId: string;
	readonly sentTimestamp: Date;
	readonly timeoutMs: number;
}

export interface EvidenceEnvelope {
	readonly success: true;
	readonly replyText: string;
	readonly reaction?: string;
	readonly durationMs: number;
	readonly sentTimestamp: string;
	readonly receivedTimestamp: string;
	readonly sentMessageId: string;
	readonly replyMessageId: string;
	readonly rawMessage: unknown;
}

export interface BufferedMessage {
	readonly messageId: string;
	readonly remoteJid: string;
	readonly text: string;
	readonly timestamp: string;
	readonly hasMedia: boolean;
}

export interface ConnectionStatus {
	readonly isConnected: boolean;
	readonly phoneNumber?: string;
	readonly targetBotJid: string;
	readonly targetGroupJid: string | null;
	readonly authDbPath: string;
	readonly logFile: string;
	readonly uptimeSeconds: number;
	readonly lastError?: string;
}

export interface PostAnnouncementResult {
	readonly success: true;
	readonly sentMessageId: string;
	readonly sentTimestamp: string;
	readonly targetGroupJid: string;
	readonly hasMedia: boolean;
	readonly mediaType?: string;
}

export class ReplyTimeoutError extends Error {
	public readonly durationMs: number;
	public readonly sentMessageId: string;

	constructor(timeoutMs: number, durationMs: number, sentMessageId: string) {
		super(
			`TIMEOUT: Timed out waiting for Iny bot reply after ${timeoutMs}ms. Bot did not respond within the deadline.`,
		);
		this.name = "ReplyTimeoutError";
		this.durationMs = durationMs;
		this.sentMessageId = sentMessageId;
	}
}

interface PendingAwaiter {
	sentMessageId: string;
	sentTimestamp: Date;
	readonly resolve: (value: EvidenceEnvelope) => void;
	readonly reject: (reason: Error) => void;
	readonly timer: ReturnType<typeof setTimeout>;
	reaction?: string;
}

function extractText(unwrapped: proto.IMessage): string | null {
	return (
		unwrapped.conversation ||
		unwrapped.extendedTextMessage?.text ||
		unwrapped.imageMessage?.caption ||
		unwrapped.documentMessage?.caption ||
		null
	);
}

/** Tracks inbound bot/group messages, `@lid` sender aliases, reactions, and pending reply awaiters. */
export class MessageTracker {
	public readonly maxCapacity: number;
	private buffer: BufferedMessage[] = [];
	private pending: PendingAwaiter | null = null;
	private botLid: string | null = null;

	constructor(
		private readonly botJid: string,
		private readonly testGroupJid: string | null = null,
		maxCapacity: number = MAX_BUFFER_CAPACITY,
	) {
		this.maxCapacity = maxCapacity;
	}

	public awaitReply(
		options: AwaitReplyOptions,
		dispatch?: () => Promise<{ sentMessageId: string; sentTimestamp: string }>,
	): Promise<EvidenceEnvelope> {
		if (this.pending !== null) {
			const previous = this.pending;
			this.pending = null;
			clearTimeout(previous.timer);
			previous.reject(new Error("SUPERSEDED: A new reply awaiter was initiated"));
		}

		const { timeoutMs } = options;
		const startTime = Date.now();
		let resolvePromise!: (value: EvidenceEnvelope) => void;
		let rejectPromise!: (reason: Error) => void;

		const waitPromise = new Promise<EvidenceEnvelope>((resolve, reject) => {
			resolvePromise = resolve;
			rejectPromise = reject;
		});

		const entry: PendingAwaiter = {
			sentMessageId: options.sentMessageId,
			sentTimestamp: options.sentTimestamp,
			resolve: resolvePromise,
			reject: rejectPromise,
			timer: setTimeout(() => {
				if (this.pending !== entry) return;
				this.pending = null;
				rejectPromise(
					new ReplyTimeoutError(timeoutMs, Date.now() - startTime, entry.sentMessageId),
				);
			}, timeoutMs),
		};
		this.pending = entry;

		if (dispatch) {
			void (async () => {
				try {
					const sent = await dispatch();
					if (this.pending === entry) {
						entry.sentMessageId = sent.sentMessageId;
						entry.sentTimestamp = new Date(sent.sentTimestamp);
					}
				} catch (err) {
					if (this.pending === entry) {
						clearTimeout(entry.timer);
						this.pending = null;
						rejectPromise(err instanceof Error ? err : new Error(String(err)));
					}
				}
			})();
		}

		return waitPromise;
	}

	public handleIncomingMessage(msg: proto.IWebMessageInfo): void {
		if (msg.key?.fromMe || !msg.message) return;
		const unwrapped = normalizeMessageContent(msg.message);
		if (!unwrapped) return;

		const rJid = msg.key?.remoteJid;
		if (this.testGroupJid && rJid && WhatsAppJid.isSameJid(rJid, this.testGroupJid)) {
			const text = extractText(unwrapped);
			if (text !== null) {
				this.recordMessage(msg, unwrapped, text, this.testGroupJid);
			}
			return;
		}

		if (!this.isFromBot(msg)) return;
		if (this.tryCaptureReaction(unwrapped)) return;

		const text = extractText(unwrapped);
		if (text === null) return;

		this.recordMessage(msg, unwrapped, text, this.botJid);
		this.tryResolvePending(msg, text);
	}

	public getMessages(remoteJid: string, limit: number = this.maxCapacity): BufferedMessage[] {
		if (limit <= 0) return [];
		return this.buffer
			.filter((msg) => WhatsAppJid.isSameJid(msg.remoteJid, remoteJid))
			.slice(-limit)
			.reverse();
	}

	public drain(remoteJid?: string): number {
		if (remoteJid === undefined) {
			const count = this.buffer.length;
			this.buffer.length = 0;
			return count;
		}
		const prev = this.buffer.length;
		this.buffer = this.buffer.filter((msg) => !WhatsAppJid.isSameJid(msg.remoteJid, remoteJid));
		return prev - this.buffer.length;
	}

	public dispose(): void {
		if (this.pending !== null) {
			const active = this.pending;
			this.pending = null;
			clearTimeout(active.timer);
			active.reject(new Error("SHUTDOWN: Test client is shutting down"));
		}
	}

	private isFromBot(msg: proto.IWebMessageInfo): boolean {
		const rJid = msg.key?.remoteJid;
		const alt = (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
		if (rJid && WhatsAppJid.isSameJid(rJid, this.botJid)) {
			return true;
		}
		if (alt && WhatsAppJid.isSameJid(alt, this.botJid)) {
			if (rJid && WhatsAppJid.isLidUser(rJid)) {
				this.botLid = WhatsAppJid.normalize(rJid) ?? this.botLid;
			}
			return true;
		}
		return Boolean(this.botLid && rJid && WhatsAppJid.isSameJid(rJid, this.botLid));
	}

	private tryCaptureReaction(unwrapped: proto.IMessage): boolean {
		const reaction = unwrapped.reactionMessage?.text;
		const targetId = unwrapped.reactionMessage?.key?.id;
		if (
			reaction &&
			this.pending &&
			(!this.pending.sentMessageId || targetId === this.pending.sentMessageId)
		) {
			this.pending.reaction = reaction;
			return true;
		}
		return false;
	}

	private recordMessage(
		msg: proto.IWebMessageInfo,
		unwrapped: proto.IMessage,
		text: string,
		remoteJid: string,
	): void {
		if (this.buffer.length >= this.maxCapacity) {
			this.buffer.shift();
		}
		this.buffer.push({
			messageId: msg.key?.id || "",
			remoteJid,
			text,
			timestamp: new Date().toISOString(),
			hasMedia: Boolean(unwrapped.imageMessage || unwrapped.documentMessage),
		});
	}

	private tryResolvePending(msg: proto.IWebMessageInfo, text: string): void {
		if (!this.pending) return;
		const sentSec =
			Math.floor(this.pending.sentTimestamp.getTime() / 1000) - CLOCK_SKEW_TOLERANCE_SECONDS;
		const msgSec = Number(msg.messageTimestamp || 0);
		if (msgSec > 0 && msgSec < sentSec) return;

		const pending = this.pending;
		this.pending = null;
		clearTimeout(pending.timer);
		const now = new Date();
		pending.resolve({
			success: true,
			replyText: text,
			reaction: pending.reaction,
			durationMs: now.getTime() - pending.sentTimestamp.getTime(),
			sentTimestamp: pending.sentTimestamp.toISOString(),
			receivedTimestamp: now.toISOString(),
			sentMessageId: pending.sentMessageId,
			replyMessageId: msg.key?.id || "",
			rawMessage: msg,
		});
	}
}

async function readMediaFile(mediaPath: string): Promise<Buffer> {
	try {
		return await fsp.readFile(mediaPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`FILE_NOT_FOUND: Media file not found at ${mediaPath}`);
		}
		throw err;
	}
}

/** Baileys socket manager and tool operations for the WhatsApp test-client MCP server. */
export class WhatsAppTestClient {
	private socket: WASocket | null = null;
	private closeAuth: (() => void) | null = null;
	private isConnected = false;
	private isShuttingDown = false;
	private reconnectAttempts = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private lastError: string | undefined = undefined;
	private readonly startTime = Date.now();
	private readonly tracker: MessageTracker;

	constructor(
		private readonly config: TestClientConfig,
		private readonly logger: Logger,
	) {
		this.tracker = new MessageTracker(config.botJid, config.testGroupJid);
	}

	public hasCredentials(): boolean {
		return fs.existsSync(this.config.authDbPath);
	}

	public async connect(): Promise<void> {
		if (this.socket && this.isConnected) return;

		if (!this.hasCredentials()) {
			this.lastError =
				'UNAUTHENTICATED: No WhatsApp credentials found. Run "npm run test-client:pair" to pair.';
			return;
		}

		this.closeAuthHandle();
		this.isShuttingDown = false;
		this.lastError = undefined;
		this.clearReconnectTimer();

		try {
			const { state, saveCreds, close } = await useSqliteAuthState({
				dbPath: this.config.authDbPath,
				driver: "node:sqlite",
			});
			this.closeAuth = close;

			if (this.isShuttingDown) {
				this.closeAuthHandle();
				return;
			}
			if (!state.creds.registered) {
				this.closeAuthHandle();
				this.lastError =
					'UNAUTHENTICATED: WhatsApp credentials are not registered. Run "npm run test-client:pair" to pair.';
				return;
			}

			const { version, isLatest, error } = await fetchLatestWaWebVersion();
			if (this.isShuttingDown) {
				this.closeAuthHandle();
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
				logger: pino({ level: "silent" }),
			});

			const previousSocket = this.socket;
			this.socket = sock;
			this.isConnected = false;
			previousSocket?.end(undefined);

			this.registerSocketEvents(sock, saveCreds);
		} catch (err) {
			this.closeAuthHandle();
			throw err;
		}
	}

	public disconnect(): void {
		this.isShuttingDown = true;
		this.isConnected = false;
		this.clearReconnectTimer();
		this.tracker.dispose();

		if (this.socket !== null) {
			const active = this.socket;
			this.socket = null;
			active.end(undefined);
		}
		this.closeAuthHandle();
	}

	public async chatWithBot(message: string, timeoutMs: number): Promise<EvidenceEnvelope> {
		this.tracker.drain(this.config.botJid);
		return this.tracker.awaitReply(
			{ sentMessageId: "", sentTimestamp: new Date(), timeoutMs },
			async () => {
				const socket = this.getSocket();
				const sent = await socket.sendMessage(this.config.botJid, { text: message });
				return {
					sentMessageId: sent?.key?.id ?? "",
					sentTimestamp: new Date().toISOString(),
				};
			},
		);
	}

	public async postGroupAnnouncement(options: {
		text?: string;
		mediaPath?: string;
	}): Promise<PostAnnouncementResult> {
		if (!this.config.testGroupJid) {
			throw new Error("MISSING_CONFIG: INY_TEST_GROUP_JID is not configured");
		}

		const trimmedText = options.text?.trim();
		const trimmedMediaPath = options.mediaPath?.trim();
		const socket = this.getSocket();
		const { payload, hasMedia, mediaType } = await this.buildMediaPayload(
			trimmedText || undefined,
			trimmedMediaPath || undefined,
		);
		const sent = await socket.sendMessage(this.config.testGroupJid, payload);

		return {
			success: true,
			sentMessageId: sent?.key?.id ?? "",
			sentTimestamp: new Date().toISOString(),
			targetGroupJid: this.config.testGroupJid,
			hasMedia,
			mediaType,
		};
	}

	public getRecentMessages(
		target: "bot" | "food_announcements_group",
		limit: number,
	): {
		readonly target: "bot" | "food_announcements_group";
		readonly targetJid: string;
		readonly count: number;
		readonly messages: readonly Omit<BufferedMessage, "remoteJid">[];
	} {
		let jid = this.config.botJid;
		if (target === "food_announcements_group") {
			if (!this.config.testGroupJid) {
				throw new Error("MISSING_CONFIG: INY_TEST_GROUP_JID is not configured");
			}
			jid = this.config.testGroupJid;
		}

		const messages = this.tracker.getMessages(jid, limit).map((m) => ({
			messageId: m.messageId,
			timestamp: m.timestamp,
			text: m.text,
			hasMedia: m.hasMedia,
		}));

		return { target, targetJid: jid, count: messages.length, messages };
	}

	public drainInbox(): {
		readonly success: true;
		readonly drainedCount: number;
		readonly timestamp: string;
	} {
		return {
			success: true,
			drainedCount: this.tracker.drain(),
			timestamp: new Date().toISOString(),
		};
	}

	public getStatus(): ConnectionStatus {
		const liveUserId = this.socket?.user?.id;
		const phoneNumber =
			typeof liveUserId === "string"
				? (WhatsAppJid.toPhoneNumber(liveUserId) ?? undefined)
				: undefined;
		return {
			isConnected: this.isConnected,
			phoneNumber,
			targetBotJid: this.config.botJid,
			targetGroupJid: this.config.testGroupJid,
			authDbPath: this.config.authDbPath,
			logFile: this.config.logFile,
			uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
			...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
		};
	}

	public getSocket(): WASocket {
		if (this.socket) return this.socket;
		if (this.lastError !== undefined) throw new Error(this.lastError);
		if (!this.hasCredentials()) {
			throw new Error(
				'UNAUTHENTICATED: No WhatsApp credentials found. Run "npm run test-client:pair" to pair.',
			);
		}
		throw new Error("SOCKET_NOT_INITIALIZED: Connect must be called first");
	}

	private async buildMediaPayload(
		caption: string | undefined,
		mediaPath: string | undefined,
	): Promise<{ payload: AnyMessageContent; hasMedia: boolean; mediaType?: string }> {
		if (!mediaPath) {
			return { payload: { text: caption ?? "" }, hasMedia: false };
		}

		const ext = path.extname(mediaPath).toLowerCase();
		if (ext === ".pdf") {
			const buffer = await readMediaFile(mediaPath);
			return {
				payload: {
					document: buffer,
					mimetype: "application/pdf",
					caption,
					fileName: path.basename(mediaPath),
				},
				hasMedia: true,
				mediaType: "application/pdf",
			};
		}

		const imageMimeType = SUPPORTED_IMAGE_MIME_TYPES[ext];
		if (!imageMimeType) {
			throw new Error(
				`INVALID_MEDIA_TYPE: Unsupported media extension "${ext || "(none)"}". Supported types: .pdf, .jpg, .jpeg, .png, .webp`,
			);
		}

		const buffer = await readMediaFile(mediaPath);
		return {
			payload: { image: buffer, caption, mimetype: imageMimeType },
			hasMedia: true,
			mediaType: imageMimeType,
		};
	}

	private registerSocketEvents(sock: WASocket, saveCreds: () => Promise<void>): void {
		sock.ev.on("creds.update", () => {
			if (this.socket !== sock) return;
			void saveCreds().catch((err: unknown) => {
				this.logger.error(
					{ err: err instanceof Error ? err.message : String(err) },
					"Failed to save WhatsApp test client credentials",
				);
			});
		});

		sock.ev.on("connection.update", (update) => {
			if (this.socket !== sock) return;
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
			if (this.socket !== sock) return;
			for (const msg of upsert.messages) {
				try {
					this.tracker.handleIncomingMessage(msg);
				} catch (err) {
					this.logger.error(
						{ err: err instanceof Error ? err.message : String(err) },
						"Failed to handle incoming WhatsApp message",
					);
				}
			}
		});
	}

	private handleDisconnect(lastDisconnect: { error?: Error; date?: Date } | undefined): void {
		if (this.isShuttingDown) return;

		const statusCode = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
		const terminalPolicy =
			statusCode !== undefined ? TERMINAL_DISCONNECT_POLICIES[statusCode] : undefined;

		if (terminalPolicy) {
			this.socket = null;
			this.lastError = terminalPolicy.statusError;
			this.closeAuthHandle();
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
			if (this.isShuttingDown) return;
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

	private closeAuthHandle(): void {
		if (this.closeAuth !== null) {
			try {
				this.closeAuth();
			} catch {
				// Ignore SQLite close errors during teardown or reconnect.
			}
			this.closeAuth = null;
		}
	}
}
