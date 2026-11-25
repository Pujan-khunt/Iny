/**
 * Represents a raw message item stored inside the recent messages buffer.
 */
export interface BufferedMessageItem {
	messageId: string;
	remoteJid: string;
	text: string;
	timestamp: string;
	hasMedia: boolean;
	reaction?: string;
}

/**
 * Formatted message item returned in the get_recent_messages output envelope.
 */
export interface RecentMessageItem {
	messageId: string;
	timestamp: string;
	text: string;
	hasMedia: boolean;
	reaction?: string;
}

/**
 * Structured output envelope returned by the get_recent_messages tool.
 */
export interface RecentMessagesEnvelope {
	target: "bot" | "group";
	targetJid: string;
	count: number;
	messages: RecentMessageItem[];
}

/**
 * In-memory circular buffer preserving recent WhatsApp stanzas for test assertion.
 */
export class RecentMessagesBuffer {
	private readonly buffer: BufferedMessageItem[] = [];

	/**
	 * Creates a new buffer instance with a bounded capacity.
	 *
	 * @param maxCapacity Maximum number of messages to retain before dropping oldest.
	 */
	constructor(private readonly maxCapacity: number = 50) {}

	/**
	 * Pushes a new incoming message into the buffer, evicting the oldest if capacity is reached.
	 *
	 * @param item The message item to buffer.
	 */
	public push(item: BufferedMessageItem): void {
		if (this.buffer.length >= this.maxCapacity) {
			this.buffer.shift();
		}
		this.buffer.push(item);
	}

	/**
	 * Retrieves the most recent messages matching a given remote JID.
	 *
	 * @param remoteJid The remote JID to filter by.
	 * @param limit Maximum number of messages to return.
	 * @returns Array of buffered message items in chronological descending order.
	 */
	public getMessages(remoteJid: string, limit: number = 5): BufferedMessageItem[] {
		return this.buffer
			.filter((msg) => msg.remoteJid === remoteJid)
			.slice(-limit)
			.reverse();
	}

	/**
	 * Flushes all messages from the buffer.
	 *
	 * @returns Number of messages drained.
	 */
	public drain(): number {
		const count = this.buffer.length;
		this.buffer.length = 0;
		return count;
	}
}
