import type { proto } from "@whiskeysockets/baileys";
import { RecentMessagesBuffer } from "./RecentMessagesBuffer";
import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";

export interface AwaitReplyOptions {
	sentMessageId: string;
	sentTimestamp: Date;
	timeoutMs?: number;
}

export interface EvidenceEnvelope {
	success: true;
	replyText: string;
	reaction?: string;
	durationMs: number;
	sentTimestamp: string;
	receivedTimestamp: string;
	sentMessageId: string;
	replyMessageId: string;
	rawMessage: unknown;
}

interface PendingAwaiter {
	options: AwaitReplyOptions;
	resolve: (value: EvidenceEnvelope) => void;
	reject: (reason: Error) => void;
	timer: NodeJS.Timeout;
	reaction?: string;
}

export class TestMessageAwaiter {
	private pending: PendingAwaiter | null = null;
	private botLid: string | null = null;

	constructor(
		private readonly botJid: string,
		private readonly buffer: RecentMessagesBuffer,
	) {}

	public async awaitReply(options: AwaitReplyOptions): Promise<EvidenceEnvelope> {
		if (this.pending) {
			clearTimeout(this.pending.timer);
			this.pending.reject(new Error("SUPERSEDED: A new reply awaiter was initiated"));
		}

		const timeout = options.timeoutMs ?? 45000;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending = null;
				reject(new Error(`TIMEOUT: Timed out waiting for Iny bot reply after ${timeout}ms`));
			}, timeout);
			this.pending = { options, resolve, reject, timer };
		});
	}

	public handleIncomingMessage(msg: proto.IWebMessageInfo): void {
		if (!this.isFromBot(msg)) return;
		if (this.tryCaptureReaction(msg)) return;
		const text = this.extractMessageText(msg);
		if (!text) return;
		this.recordBufferedMessage(msg, text);
		this.tryResolvePending(msg, text);
	}

	private isFromBot(msg: proto.IWebMessageInfo): boolean {
		if (msg.key?.fromMe) return false;
		const rJid = msg.key?.remoteJid;
		const alt = (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
		return this.matchesDirectOrAlt(rJid, alt) || this.matchesCachedLid(rJid);
	}

	private matchesDirectOrAlt(rJid?: string | null, alt?: string): boolean {
		if (rJid && this.matchesBot(rJid)) return true;
		if (alt && this.matchesBot(alt)) {
			if (rJid && WhatsAppJid.isLidUser(rJid)) this.botLid = WhatsAppJid.normalize(rJid);
			return true;
		}
		return false;
	}

	private matchesCachedLid(rJid?: string | null): boolean {
		return Boolean(this.botLid && rJid && this.isSame(rJid, this.botLid));
	}

	private matchesBot(jid: string): boolean {
		return jid === this.botJid || this.isSame(jid, this.botJid);
	}

	private isSame(a: string, b: string): boolean {
		const na = WhatsAppJid.normalize(a);
		const nb = WhatsAppJid.normalize(b);
		return Boolean((na && nb && na === nb) || WhatsAppJid.areSameUser(a, b));
	}

	private tryCaptureReaction(msg: proto.IWebMessageInfo): boolean {
		const reaction = msg.message?.reactionMessage?.text;
		if (reaction && this.pending) {
			this.pending.reaction = reaction;
			return true;
		}
		return false;
	}

	private recordBufferedMessage(msg: proto.IWebMessageInfo, text: string): void {
		const m = msg.message;
		this.buffer.push({
			messageId: msg.key?.id || "",
			remoteJid: this.botJid,
			text,
			timestamp: new Date().toISOString(),
			hasMedia: Boolean(m?.imageMessage || m?.documentMessage),
		});
	}

	private tryResolvePending(msg: proto.IWebMessageInfo, text: string): void {
		if (!this.pending) return;
		const sentSec = Math.floor(this.pending.options.sentTimestamp.getTime() / 1000) - 2;
		const msgSec = Number(msg.messageTimestamp || 0);
		if (msgSec > 0 && msgSec < sentSec) return;

		clearTimeout(this.pending.timer);
		const now = new Date();
		const durationMs = now.getTime() - this.pending.options.sentTimestamp.getTime();
		const envelope: EvidenceEnvelope = {
			success: true,
			replyText: text,
			reaction: this.pending.reaction,
			durationMs,
			sentTimestamp: this.pending.options.sentTimestamp.toISOString(),
			receivedTimestamp: now.toISOString(),
			sentMessageId: this.pending.options.sentMessageId,
			replyMessageId: msg.key?.id || "",
			rawMessage: msg,
		};

		const res = this.pending.resolve;
		this.pending = null;
		res(envelope);
	}

	private extractMessageText(msg: proto.IWebMessageInfo): string | null {
		const m = msg.message;
		return m ? m.conversation || m.extendedTextMessage?.text || this.extractMediaCaption(m) : null;
	}

	private extractMediaCaption(m: proto.IMessage): string | null {
		return m.imageMessage?.caption || m.documentMessage?.caption || null;
	}
}
