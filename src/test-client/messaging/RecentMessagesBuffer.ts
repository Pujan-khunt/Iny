/**
 * Bounded in-memory FIFO buffer retaining recent inbound WhatsApp messages
 * for pull-based MCP inspection (`get_recent_messages`) and test-slate draining.
 */

import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";

const DEFAULT_MAX_CAPACITY = 50;
const DEFAULT_FETCH_LIMIT = 5;

export interface BufferedMessageItem {
	readonly messageId: string;
	readonly remoteJid: string;
	readonly text: string;
	readonly timestamp: string;
	readonly hasMedia: boolean;
}

/** Retains the most recent inbound messages per process with canonical JID filtering. */
export class RecentMessagesBuffer {
	public readonly maxCapacity: number;
	private buffer: BufferedMessageItem[] = [];

	constructor(maxCapacity: number = DEFAULT_MAX_CAPACITY) {
		if (!Number.isInteger(maxCapacity) || maxCapacity <= 0) {
			throw new RangeError("maxCapacity must be a positive integer");
		}
		this.maxCapacity = maxCapacity;
	}

	/** Appends an incoming message, evicting the oldest entry when at capacity. */
	public push(item: BufferedMessageItem): void {
		if (this.buffer.length >= this.maxCapacity) {
			this.buffer.shift();
		}
		this.buffer.push(item);
	}

	/** Returns up to `limit` buffered messages matching `remoteJid` in newest-first order. */
	public getMessages(
		remoteJid: string,
		limit: number = DEFAULT_FETCH_LIMIT,
	): BufferedMessageItem[] {
		if (limit <= 0) {
			return [];
		}
		return this.buffer
			.filter((msg) => WhatsAppJid.isSameJid(msg.remoteJid, remoteJid))
			.slice(-limit)
			.reverse();
	}

	/** Clears all buffered messages, or only those matching `remoteJid`, returning the removed count. */
	public drain(remoteJid?: string): number {
		if (remoteJid === undefined) {
			const count = this.buffer.length;
			this.buffer.length = 0;
			return count;
		}
		const previousLength = this.buffer.length;
		this.buffer = this.buffer.filter((msg) => !WhatsAppJid.isSameJid(msg.remoteJid, remoteJid));
		return previousLength - this.buffer.length;
	}
}
