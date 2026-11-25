import type { proto } from "@whiskeysockets/baileys";
import { RecentMessagesBuffer } from "./RecentMessagesBuffer";
import { AwaitReplyOptions, EvidenceEnvelope, PendingAwaiter } from "./types";
import { extractMessageText } from "./messageTextExtractor";
import { matchBotSender } from "./jidMatcher";
import { buildEvidenceEnvelope, createTimeoutError } from "./awaiterUtils";

export type { AwaitReplyOptions, EvidenceEnvelope };

/**
 * Manages full-duplex conversational response awaiting, reaction capture, and message buffering.
 */
export class TestMessageAwaiter {
	private pending: PendingAwaiter | null = null;
	private botLid: string | null = null;

	/**
	 * Creates a new TestMessageAwaiter.
	 *
	 * @param botJid Canonical JID of the Iny bot to match.
	 * @param buffer In-memory buffer storing recent messages.
	 * @param testGroupJid Optional group JID to buffer broadcast announcements.
	 */
	constructor(
		private readonly botJid: string,
		private readonly buffer: RecentMessagesBuffer,
		private readonly testGroupJid?: string,
	) {}

	/**
	 * Arms the reply awaiter and optionally executes a dispatch action atomically.
	 *
	 * @param options Awaiting options including timeout and timestamps.
	 * @param dispatch Optional async callback dispatching the message.
	 * @returns Promise resolving to the EvidenceEnvelope or rejecting on timeout.
	 */
	public async awaitReply(
		options: AwaitReplyOptions,
		dispatch?: () => Promise<{ sentMessageId: string; sentTimestamp: string }>,
	): Promise<EvidenceEnvelope> {
		if (this.pending) {
			clearTimeout(this.pending.timer);
			this.pending.reject(new Error("SUPERSEDED: A new reply awaiter was initiated"));
		}

		const timeout = options.timeoutMs ?? 45000;
		const startTime = Date.now();

		const waitPromise = new Promise<EvidenceEnvelope>((resolve, reject) => {
			const timer = setTimeout(() => {
				const sentId = this.pending?.options.sentMessageId || options.sentMessageId;
				this.pending = null;
				reject(createTimeoutError(timeout, startTime, sentId));
			}, timeout);
			this.pending = { options, resolve, reject, timer };
		});

		if (dispatch) {
			try {
				const sent = await dispatch();
				if (this.pending) {
					this.pending.options.sentMessageId = sent.sentMessageId;
					this.pending.options.sentTimestamp = new Date(sent.sentTimestamp);
				}
			} catch (sendErr) {
				if (this.pending) clearTimeout(this.pending.timer);
				this.pending = null;
				throw sendErr;
			}
		}

		return waitPromise;
	}

	/**
	 * Processes an incoming Baileys message stanza from the socket.
	 *
	 * @param msg Received WhatsApp message.
	 */
	public handleIncomingMessage(msg: proto.IWebMessageInfo): void {
		if (msg.key?.fromMe) return;
		const rJid = msg.key?.remoteJid;
		if (this.testGroupJid && rJid === this.testGroupJid) {
			const text = extractMessageText(msg);
			if (text !== null) this.recordBufferedMessage(msg, text, this.testGroupJid);
			return;
		}
		if (!this.isFromBot(msg)) return;
		if (this.tryCaptureReaction(msg)) return;
		const text = extractMessageText(msg);
		if (!text) return;
		this.recordBufferedMessage(msg, text, this.botJid);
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

	private tryCaptureReaction(msg: proto.IWebMessageInfo): boolean {
		const reaction = msg.message?.reactionMessage?.text;
		const targetId = msg.message?.reactionMessage?.key?.id;
		if (
			reaction &&
			this.pending &&
			(!this.pending.options.sentMessageId || targetId === this.pending.options.sentMessageId)
		) {
			this.pending.reaction = reaction;
			return true;
		}
		return false;
	}

	private recordBufferedMessage(msg: proto.IWebMessageInfo, text: string, remoteJid: string): void {
		this.buffer.push({
			messageId: msg.key?.id || "",
			remoteJid,
			text,
			timestamp: new Date().toISOString(),
			hasMedia: Boolean(msg.message?.imageMessage || msg.message?.documentMessage),
		});
	}

	private tryResolvePending(msg: proto.IWebMessageInfo, text: string): void {
		if (!this.pending) return;
		const sentSec = Math.floor(this.pending.options.sentTimestamp.getTime() / 1000) - 2;
		const msgSec = Number(msg.messageTimestamp || 0);
		if (msgSec > 0 && msgSec < sentSec) return;

		clearTimeout(this.pending.timer);
		const envelope = buildEvidenceEnvelope(this.pending.options, text, msg, this.pending.reaction);
		const res = this.pending.resolve;
		this.pending = null;
		res(envelope);
	}
}
