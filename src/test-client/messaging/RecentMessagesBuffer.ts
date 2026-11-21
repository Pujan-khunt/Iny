export interface BufferedMessageItem {
	messageId: string;
	remoteJid: string;
	text: string;
	timestamp: string;
	hasMedia: boolean;
	reaction?: string;
}

export class RecentMessagesBuffer {
	private readonly buffer: BufferedMessageItem[] = [];

	constructor(private readonly maxCapacity: number = 50) {}

	public push(item: BufferedMessageItem): void {
		if (this.buffer.length >= this.maxCapacity) {
			this.buffer.shift();
		}
		this.buffer.push(item);
	}

	public getMessages(remoteJid: string, limit: number = 5): BufferedMessageItem[] {
		return this.buffer
			.filter((msg) => msg.remoteJid === remoteJid)
			.slice(-limit)
			.reverse();
	}

	public drain(): number {
		const count = this.buffer.length;
		this.buffer.length = 0;
		return count;
	}
}
