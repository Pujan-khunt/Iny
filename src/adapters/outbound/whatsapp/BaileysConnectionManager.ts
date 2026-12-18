/**
 * Coordinates the Baileys WebSocket lifecycle: WA Web version negotiation, socket creation,
 * credential saving, first-time pairing, disconnect recovery, and clean shutdown.
 */
import { Boom } from "@hapi/boom";
import makeWASocket, {
	DisconnectReason,
	WASocket,
	BaileysEventMap,
	fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import { BaileysPairingManager } from "./BaileysPairingManager";
import type { BaileysSession, BaileysSessionManagerPort } from "./PostgresBaileysSessionManager";

const DEFAULT_RECONNECT_DELAY_MS = 3_000;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 60_000;
const DEFAULT_MAX_BAD_SESSION_RETRIES = 5;

type BaileysLogger = NonNullable<Parameters<typeof makeWASocket>[0]["logger"]>;

interface TerminalDisconnectPolicy {
	readonly purgeSession: boolean;
	readonly fatalReason: string;
	readonly logMessage: string;
}

const TERMINAL_DISCONNECT_POLICIES: Readonly<Record<number, TerminalDisconnectPolicy>> = {
	[DisconnectReason.loggedOut]: {
		purgeSession: true,
		fatalReason: "whatsapp-logged-out",
		logMessage: "WhatsApp session was logged out by the device. Credential purge required.",
	},
	[DisconnectReason.connectionReplaced]: {
		purgeSession: false,
		fatalReason: "whatsapp-connection-replaced",
		logMessage: "WhatsApp connection replaced by another session. Stopping reconnects.",
	},
	[DisconnectReason.forbidden]: {
		purgeSession: false,
		fatalReason: "whatsapp-forbidden",
		logMessage: "WhatsApp connection forbidden. Stopping reconnects.",
	},
	[DisconnectReason.multideviceMismatch]: {
		purgeSession: false,
		fatalReason: "whatsapp-multidevice-mismatch",
		logMessage: "WhatsApp multi-device mismatch. Stopping reconnects.",
	},
};

function forwardBaileysLog(
	logger: LoggerPort,
	level: "warn" | "error",
	objOrMsg: unknown,
	maybeMsg?: string,
): void {
	if (typeof objOrMsg === "string") {
		logger[level](maybeMsg ? `${objOrMsg}: ${maybeMsg}` : objOrMsg);
		return;
	}
	if (typeof objOrMsg === "object" && objOrMsg !== null) {
		const { err, error, ...rest } = objOrMsg as Record<string, unknown>;
		const cause = err ?? error;
		const context: Record<string, unknown> = {
			...(cause !== undefined ? { error: cause } : {}),
			...rest,
		};
		logger[level](
			maybeMsg ?? "Baileys socket log",
			Object.keys(context).length > 0 ? context : undefined,
		);
		return;
	}
	logger[level](maybeMsg ?? String(objOrMsg));
}

function createBaileysLogger(logger: LoggerPort): BaileysLogger {
	return {
		level: "warn",
		child: (bindings: Record<string, unknown>) => createBaileysLogger(logger.child(bindings)),
		trace: () => {},
		debug: () => {},
		info: () => {},
		warn: (objOrMsg: unknown, maybeMsg?: string) =>
			forwardBaileysLog(logger, "warn", objOrMsg, maybeMsg),
		error: (objOrMsg: unknown, maybeMsg?: string) =>
			forwardBaileysLog(logger, "error", objOrMsg, maybeMsg),
	};
}

export interface BaileysConnectionManagerOptions {
	readonly reconnectDelayMs?: number;
	readonly maxReconnectDelayMs?: number;
	readonly maxBadSessionRetries?: number;
	readonly onFatalDisconnect?: (reason: string, error: unknown) => void;
}

export interface StartConnectionOptions {
	readonly session: BaileysSession;
	readonly botPhoneNumber: string;
	readonly signal?: AbortSignal;
}

export interface ConnectionCloseDecision {
	readonly shouldReconnect: boolean;
	readonly purgeSession: boolean;
	readonly delayMs?: number;
	readonly fatalReason?: string;
}

export type BaileysEventHandler<T extends keyof BaileysEventMap> = (
	data: BaileysEventMap[T],
) => Promise<void> | void;

interface SubscriberEntry {
	readonly original: unknown;
	readonly invoke: (data: unknown) => Promise<void> | void;
}

export class BaileysConnectionManager {
	private socket: WASocket | null = null;
	private isShuttingDown = false;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private consecutiveBadSessionRetries = 0;
	private consecutiveReconnects = 0;
	private readonly subscribers = new Map<keyof BaileysEventMap, SubscriberEntry[]>();
	private readonly reconnectDelayMs: number;
	private readonly maxReconnectDelayMs: number;
	private readonly maxBadSessionRetries: number;
	private readonly onFatalDisconnect?: (reason: string, error: unknown) => void;

	constructor(
		private readonly logger: LoggerPort,
		private readonly pairingManager: BaileysPairingManager,
		private readonly sessionManager: BaileysSessionManagerPort,
		options: BaileysConnectionManagerOptions = {},
	) {
		this.reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
		this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS;
		this.maxBadSessionRetries = options.maxBadSessionRetries ?? DEFAULT_MAX_BAD_SESSION_RETRIES;
		this.onFatalDisconnect = options.onFatalDisconnect;
	}

	/** Returns `true` when an active socket reference is currently held. */
	isConnected(): boolean {
		return this.socket !== null;
	}

	/** Returns the active `WASocket`, or `null` when disconnected. */
	getSocket(): WASocket | null {
		return this.socket;
	}

	/** Closes the active socket and cancels any pending reconnect timer. */
	disconnect(): void {
		this.isShuttingDown = true;
		this.consecutiveBadSessionRetries = 0;
		this.consecutiveReconnects = 0;
		this.clearReconnectTimer();
		if (this.socket) {
			this.socket.end(undefined);
			this.socket = null;
		}
	}

	/**
	 * Registers a listener for a Baileys event across current and future socket reconnects.
	 * Returns an unsubscribe callback.
	 */
	subscribe<T extends keyof BaileysEventMap>(
		event: T,
		handler: BaileysEventHandler<T>,
	): () => void {
		const current = this.subscribers.get(event) ?? [];
		current.push({
			original: handler,
			invoke: (data: unknown) => handler(data as BaileysEventMap[T]),
		});
		this.subscribers.set(event, current);

		return () => {
			const handlers = this.subscribers.get(event);
			if (!handlers) return;
			const remaining = handlers.filter((h) => h.original !== handler);
			if (remaining.length === 0) {
				this.subscribers.delete(event);
			} else {
				this.subscribers.set(event, remaining);
			}
		};
	}

	/**
	 * Classifies a socket close error into reconnect, backoff, and purge policy:
	 * - `loggedOut` (401): purge credentials, escalate to fatal disconnect.
	 * - `connectionReplaced` (440), `forbidden` (403), `multideviceMismatch` (411): fatal without purge.
	 * - `badSession` (500): Baileys catch-all for uncoded stream errors; retry with backoff up to limit.
	 * - `restartRequired` (515): reconnect immediately (0ms delay).
	 * - Other errors: reconnect with exponential backoff.
	 */
	handleConnectionClose(lastDisconnectError: unknown): ConnectionCloseDecision {
		const boom = lastDisconnectError as Boom | undefined;
		const statusCode = boom?.output?.statusCode;
		const disconnectData = boom?.data;
		const errorContext = {
			error: lastDisconnectError,
			...(statusCode !== undefined ? { statusCode } : {}),
			...(disconnectData !== undefined && disconnectData !== null ? { disconnectData } : {}),
		};

		if (statusCode !== undefined) {
			const terminal = TERMINAL_DISCONNECT_POLICIES[statusCode];
			if (terminal) {
				this.logger.fatal(terminal.logMessage, errorContext);
				return {
					shouldReconnect: false,
					purgeSession: terminal.purgeSession,
					fatalReason: terminal.fatalReason,
				};
			}
		}

		if (statusCode === DisconnectReason.badSession) {
			this.consecutiveBadSessionRetries += 1;
			if (this.consecutiveBadSessionRetries <= this.maxBadSessionRetries) {
				const delayMs = this.computeBackoffMs(this.consecutiveBadSessionRetries - 1);
				this.logger.warn(
					"WhatsApp connection closed with badSession (500). Scheduling reconnect.",
					{
						...errorContext,
						attempt: this.consecutiveBadSessionRetries,
						maxAttempts: this.maxBadSessionRetries,
						delayMs,
					},
				);
				return { shouldReconnect: true, purgeSession: false, delayMs };
			}

			this.logger.fatal(
				"WhatsApp session failed repeatedly with badSession (500). Exhausted retries.",
				{
					...errorContext,
					attempts: this.consecutiveBadSessionRetries,
				},
			);
			return { shouldReconnect: false, purgeSession: false, fatalReason: "whatsapp-bad-session" };
		}

		if (statusCode === DisconnectReason.restartRequired) {
			this.logger.info("WhatsApp restart required by server. Reconnecting immediately.");
			return { shouldReconnect: true, purgeSession: false, delayMs: 0 };
		}

		this.consecutiveReconnects += 1;
		const delayMs = this.computeBackoffMs(this.consecutiveReconnects - 1);
		this.logger.warn("WhatsApp connection closed. Attempting reconnect.", {
			...errorContext,
			attempt: this.consecutiveReconnects,
			delayMs,
		});
		return { shouldReconnect: true, purgeSession: false, delayMs };
	}

	private computeBackoffMs(retryIndex: number): number {
		return Math.min(this.reconnectDelayMs * 2 ** retryIndex, this.maxReconnectDelayMs);
	}

	/**
	 * Negotiates the WA Web version, opens a `WASocket`, and wires credential persistence,
	 * pairing, reconnect handling, and subscriber fan-out.
	 */
	async start(options: StartConnectionOptions): Promise<void> {
		if (options.signal?.aborted) {
			return;
		}
		this.clearReconnectTimer();
		if (this.socket) {
			this.socket.end(undefined);
			this.socket = null;
		}
		this.isShuttingDown = false;

		// Baileys ships a hardcoded WA Web revision that WhatsApp eventually rejects
		// with 405 "Connection Failure"; fetch the live revision on every attempt.
		const { version, isLatest, error } = await fetchLatestWaWebVersion(
			options.signal ? { signal: options.signal } : undefined,
		);
		if (this.isShuttingDown || options.signal?.aborted) {
			return;
		}
		if (!isLatest) {
			this.logger.warn("Could not fetch latest WhatsApp Web version; using bundled default", {
				error,
			});
		}

		const sock = makeWASocket({
			version,
			auth: options.session.state,
			// Forward Baileys warn/error protocol logs through LoggerPort while suppressing verbose debug/trace chatter.
			logger: createBaileysLogger(this.logger.child({ module: "baileys" })),
		});
		this.socket = sock;

		sock.ev.process(async (events) => {
			if (events["creds.update"]) {
				try {
					await options.session.saveCreds();
				} catch (err) {
					this.logger.error("Failed to persist WhatsApp credentials", { error: err });
				}
			}

			if (events["connection.update"]) {
				const { connection, lastDisconnect, qr } = events["connection.update"];

				if (qr && !sock.authState.creds.registered) {
					await this.pairingManager.pair(sock, options.botPhoneNumber);
				}

				if (connection === "open") {
					this.consecutiveBadSessionRetries = 0;
					this.consecutiveReconnects = 0;
					this.logger.info("WhatsApp connection opened successfully");
				} else if (connection === "close") {
					await this.onSocketClose(sock, lastDisconnect?.error, options);
				}
			}

			await this.dispatchToSubscribers(events);
		});
	}

	private async onSocketClose(
		sock: WASocket,
		lastDisconnectError: unknown,
		options: StartConnectionOptions,
	): Promise<void> {
		if (this.isShuttingDown) {
			if (this.socket === sock) {
				this.socket = null;
			}
			this.logger.info("WhatsApp connection closed during shutdown");
			return;
		}

		// Ignore a delayed close from an older socket that was already replaced by start().
		if (this.socket !== null && this.socket !== sock) {
			return;
		}
		this.socket = null;

		const decision = this.handleConnectionClose(lastDisconnectError);
		if (decision.purgeSession) {
			try {
				await this.sessionManager.purgeSession();
			} catch (err) {
				this.logger.error("Failed to purge session credentials", { error: err });
			}
		}

		if (this.isShuttingDown || options.signal?.aborted) {
			return;
		}

		if (decision.shouldReconnect) {
			this.scheduleReconnect(options, decision.delayMs ?? this.reconnectDelayMs);
		} else {
			this.onFatalDisconnect?.(decision.fatalReason ?? "whatsapp-disconnect", lastDisconnectError);
		}
	}

	private scheduleReconnect(options: StartConnectionOptions, delayMs: number): void {
		this.clearReconnectTimer();
		this.logger.info("Scheduling WhatsApp reconnect", { delayMs });
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			if (this.isShuttingDown || options.signal?.aborted) {
				return;
			}
			void this.start(options).catch((err) => {
				this.consecutiveReconnects += 1;
				const nextDelayMs = this.computeBackoffMs(this.consecutiveReconnects - 1);
				this.logger.error("WhatsApp reconnect attempt failed", {
					error: err,
					attempt: this.consecutiveReconnects,
					delayMs: nextDelayMs,
				});
				if (!this.isShuttingDown && !options.signal?.aborted) {
					this.scheduleReconnect(options, nextDelayMs);
				}
			});
		}, delayMs);
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}

	private async dispatchToSubscribers(events: Partial<BaileysEventMap>): Promise<void> {
		for (const [eventName, handlers] of this.subscribers.entries()) {
			const eventData = events[eventName];
			if (!eventData || handlers.length === 0) {
				continue;
			}

			const results = await Promise.allSettled(
				handlers.map(async (entry) => entry.invoke(eventData)),
			);
			for (const result of results) {
				if (result.status === "rejected") {
					this.logger.error(`Handler failed for event "${String(eventName)}"`, {
						error: result.reason,
						eventName,
					});
				}
			}
		}
	}
}
