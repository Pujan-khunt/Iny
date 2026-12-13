/**
 * Outbound WhatsApp adapter implementing `MessageFeedbackPort` (read receipts, typing state,
 * and message reactions) over an active Baileys socket.
 * Bubbles transport errors so callers can treat auxiliary feedback as best-effort warnings.
 */
import type { MessageFeedbackPort, TypingState } from "../../../core/ports/MessageFeedbackPort";

export interface BaileysFeedbackSocket {
	readMessages(keys: Array<{ remoteJid: string; id: string }>): Promise<void>;
	sendPresenceUpdate(type: "composing" | "paused", toJid?: string): Promise<void>;
	sendMessage(
		jid: string,
		content: { react: { text: string; key: { remoteJid: string; id: string } } },
	): Promise<unknown>;
}

export interface BaileysFeedbackSocketProvider {
	getSocket(): BaileysFeedbackSocket | null;
}

export class BaileysMessageFeedbackAdapter implements MessageFeedbackPort {
	constructor(private readonly socketProvider: BaileysFeedbackSocketProvider) {}

	async sendReadReceipt(replyTo: string, messageId: string): Promise<void> {
		await this.requireSocket().readMessages([{ remoteJid: replyTo, id: messageId }]);
	}

	async sendTypingIndicator(replyTo: string, state: TypingState): Promise<void> {
		const presence = state === "typing" ? "composing" : "paused";
		await this.requireSocket().sendPresenceUpdate(presence, replyTo);
	}

	async sendReaction(replyTo: string, messageId: string, reaction: string): Promise<void> {
		await this.transmitReaction(replyTo, messageId, reaction);
	}

	async clearReaction(replyTo: string, messageId: string): Promise<void> {
		await this.transmitReaction(replyTo, messageId, "");
	}

	private requireSocket(): BaileysFeedbackSocket {
		const socket = this.socketProvider.getSocket();
		if (!socket) {
			throw new Error("WhatsApp socket is not connected");
		}
		return socket;
	}

	private async transmitReaction(
		replyTo: string,
		messageId: string,
		reaction: string,
	): Promise<void> {
		await this.requireSocket().sendMessage(replyTo, {
			react: {
				text: reaction,
				key: { remoteJid: replyTo, id: messageId },
			},
		});
	}
}
