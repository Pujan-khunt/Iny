/**
 * Matches inbound bot and group WhatsApp stanzas (including `@lid` discovery), captures reactions,
 * buffers recent messages, and resolves armed conversational reply awaiters.
 */

import { extractMessageContent, type proto } from "@whiskeysockets/baileys";
import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";
import { RecentMessagesBuffer } from "./RecentMessagesBuffer";

const DEFAULT_TIMEOUT_MS = 45_000;
// Allow small WhatsApp server/local clock skew when filtering out stale messages from before dispatch.
const CLOCK_SKEW_TOLERANCE_SECONDS = 2;

export interface AwaitReplyOptions {
	readonly sentMessageId: string;
	readonly sentTimestamp: Date;
	readonly timeoutMs?: number;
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

/** Error thrown when an armed conversational reply awaiter exceeds its deadline. */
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

function extractDetectedLid(remoteJid: string | null | undefined): string | undefined {
	if (!remoteJid || !WhatsAppJid.isLidUser(remoteJid)) {
		return undefined;
	}
	return WhatsAppJid.normalize(remoteJid) ?? undefined;
}

function matchBotSender(
	remoteJid: string | null | undefined,
	remoteJidAlt: string | null | undefined,
	botJid: string,
	botLid: string | null,
): { matched: boolean; detectedLid?: string } {
	if (remoteJid && WhatsAppJid.isSameJid(remoteJid, botJid)) {
		return { matched: true };
	}
	if (remoteJidAlt && WhatsAppJid.isSameJid(remoteJidAlt, botJid)) {
		return { matched: true, detectedLid: extractDetectedLid(remoteJid) };
	}
	if (botLid && remoteJid && WhatsAppJid.isSameJid(remoteJid, botLid)) {
		return { matched: true };
	}
	return { matched: false };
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

function buildEvidenceEnvelope(
	pending: PendingAwaiter,
	text: string,
	msg: proto.IWebMessageInfo,
): EvidenceEnvelope {
	const now = new Date();
	return {
		success: true,
		replyText: text,
		reaction: pending.reaction,
		durationMs: now.getTime() - pending.sentTimestamp.getTime(),
		sentTimestamp: pending.sentTimestamp.toISOString(),
		receivedTimestamp: now.toISOString(),
		sentMessageId: pending.sentMessageId,
		replyMessageId: msg.key?.id || "",
		rawMessage: msg,
	};
}

/** Manages full-duplex reply awaiting, reaction capture, and inbound message buffering. */
export class TestMessageAwaiter {
	private pending: PendingAwaiter | null = null;
	private botLid: string | null = null;

	constructor(
		private readonly botJid: string,
		private readonly buffer: RecentMessagesBuffer,
		private readonly testGroupJid: string | null = null,
	) {}

	/** Arms the reply awaiter before executing optional `dispatch()` so fast replies are never missed. */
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

		const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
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
				if (this.pending !== entry) {
					return;
				}
				this.pending = null;
				rejectPromise(
					new ReplyTimeoutError(timeoutMs, Date.now() - startTime, entry.sentMessageId),
				);
			}, timeoutMs),
		};
		this.pending = entry;

		if (dispatch) {
			// Run dispatch concurrently so supersede, timeout, or dispose rejects waitPromise immediately
			// even while dispatch() is in flight, while still surfacing dispatch failures when active.
			void (async () => {
				try {
					const sent = await dispatch();
					if (this.pending === entry) {
						entry.sentMessageId = sent.sentMessageId;
						entry.sentTimestamp = new Date(sent.sentTimestamp);
					}
				} catch (sendErr) {
					if (this.pending === entry) {
						clearTimeout(entry.timer);
						this.pending = null;
						rejectPromise(sendErr instanceof Error ? sendErr : new Error(String(sendErr)));
					}
				}
			})();
		}

		return waitPromise;
	}

	/** Cancels any pending reply timer and rejects an active awaiter during shutdown. */
	public dispose(): void {
		if (this.pending !== null) {
			const active = this.pending;
			this.pending = null;
			clearTimeout(active.timer);
			active.reject(new Error("SHUTDOWN: Test client is shutting down"));
		}
	}

	/** Processes an incoming Baileys message stanza for buffering and pending reply resolution. */
	public handleIncomingMessage(msg: proto.IWebMessageInfo): void {
		if (msg.key?.fromMe || !msg.message) {
			return;
		}
		const unwrapped = extractMessageContent(msg.message);
		if (!unwrapped) {
			return;
		}

		const rJid = msg.key?.remoteJid;
		if (this.testGroupJid && rJid && WhatsAppJid.isSameJid(rJid, this.testGroupJid)) {
			const text = extractText(unwrapped);
			if (text !== null) {
				this.recordBufferedMessage(msg, unwrapped, text, this.testGroupJid);
			}
			return;
		}

		if (!this.isFromBot(msg)) {
			return;
		}
		if (this.tryCaptureReaction(unwrapped)) {
			return;
		}

		const text = extractText(unwrapped);
		if (text === null) {
			return;
		}

		this.recordBufferedMessage(msg, unwrapped, text, this.botJid);
		this.tryResolvePending(msg, text);
	}

	private isFromBot(msg: proto.IWebMessageInfo): boolean {
		const rJid = msg.key?.remoteJid;
		const alt = (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
		const { matched, detectedLid } = matchBotSender(rJid, alt, this.botJid, this.botLid);
		if (detectedLid) {
			this.botLid = detectedLid;
		}
		return matched;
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

	private recordBufferedMessage(
		msg: proto.IWebMessageInfo,
		unwrapped: proto.IMessage,
		text: string,
		remoteJid: string,
	): void {
		this.buffer.push({
			messageId: msg.key?.id || "",
			remoteJid,
			text,
			timestamp: new Date().toISOString(),
			hasMedia: Boolean(unwrapped.imageMessage || unwrapped.documentMessage),
		});
	}

	private tryResolvePending(msg: proto.IWebMessageInfo, text: string): void {
		if (!this.pending) {
			return;
		}
		const sentSec =
			Math.floor(this.pending.sentTimestamp.getTime() / 1000) - CLOCK_SKEW_TOLERANCE_SECONDS;
		const msgSec = Number(msg.messageTimestamp || 0);
		if (msgSec > 0 && msgSec < sentSec) {
			return;
		}

		const pending = this.pending;
		this.pending = null;
		clearTimeout(pending.timer);
		pending.resolve(buildEvidenceEnvelope(pending, text, msg));
	}
}
