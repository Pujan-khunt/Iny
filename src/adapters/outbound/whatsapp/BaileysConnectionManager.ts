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
import pino from "pino";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import { BaileysPairingManager } from "./BaileysPairingManager";
import type { BaileysSession, BaileysSessionManagerPort } from "./PostgresBaileysSessionManager";

const DEFAULT_RECONNECT_DELAY_MS = 3_000;

export interface BaileysConnectionManagerOptions {
	readonly reconnectDelayMs?: number;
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
	private readonly subscribers = new Map<keyof BaileysEventMap, SubscriberEntry[]>();
	private readonly reconnectDelayMs: number;

	constructor(
		private readonly logger: LoggerPort,
		private readonly pairingManager: BaileysPairingManager,
		private readonly sessionManager: BaileysSessionManagerPort,
		options: BaileysConnectionManagerOptions = {},
	) {
		this.reconnectDelayMs = options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS;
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
	 * Classifies a socket close error into reconnect and credential-purge policy:
	 * - `loggedOut` (401): purge credentials and stop.
	 * - `badSession` (500): halt without purging so corrupted state can be inspected.
	 * - `restartRequired` (515): reconnect immediately (0ms delay).
	 * - Other errors: reconnect after `reconnectDelayMs`.
	 */
	handleConnectionClose(lastDisconnectError: unknown): ConnectionCloseDecision {
		const statusCode = (lastDisconnectError as Boom)?.output?.statusCode;

		if (statusCode === DisconnectReason.loggedOut) {
			this.logger.fatal(
				"WhatsApp session was logged out by the device. Credential purge required.",
			);
			return { shouldReconnect: false, purgeSession: true };
		}

		if (statusCode === DisconnectReason.badSession) {
			this.logger.fatal(
				"WhatsApp session corrupted or invalid (badSession). Manual restart required.",
			);
			return { shouldReconnect: false, purgeSession: false };
		}

		if (statusCode === DisconnectReason.restartRequired) {
			this.logger.info("WhatsApp restart required by server. Reconnecting immediately.");
			return { shouldReconnect: true, purgeSession: false, delayMs: 0 };
		}

		this.logger.warn("WhatsApp connection closed. Attempting reconnect.", {
			error: lastDisconnectError,
			...(statusCode !== undefined ? { statusCode } : {}),
		});
		return { shouldReconnect: true, purgeSession: false, delayMs: this.reconnectDelayMs };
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
			// Silence Baileys' own noisy stdout Pino logger; lifecycle logs go through LoggerPort.
			logger: pino({ level: "silent" }),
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

		if (decision.shouldReconnect && !this.isShuttingDown && !options.signal?.aborted) {
			this.scheduleReconnect(options, decision.delayMs ?? this.reconnectDelayMs);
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
				this.logger.error("WhatsApp reconnect attempt failed", { error: err });
				if (!this.isShuttingDown && !options.signal?.aborted) {
					this.scheduleReconnect(options, this.reconnectDelayMs);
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
