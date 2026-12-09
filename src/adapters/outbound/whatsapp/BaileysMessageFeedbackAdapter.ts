import type { MessageFeedbackPort, TypingState } from "../../../core/ports/MessageFeedbackPort";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import { BaileysConnectionManager } from "./BaileysConnectionManager";

/**
 * Outbound transport adapter implementing MessageFeedbackPort to deliver
 * interactive conversational feedback over the active WhatsApp socket connection.
 */
export class BaileysMessageFeedbackAdapter implements MessageFeedbackPort {
	constructor(
		private readonly connectionManager: BaileysConnectionManager,
		private readonly logger: LoggerPort,
	) {}

	async sendReadReceipt(replyTo: string, messageId: string): Promise<void> {
		const socket = this.connectionManager.getSocket();
		if (!socket) {
			throw new Error("WhatsApp socket is not connected");
		}

		try {
			await socket.readMessages([{ remoteJid: replyTo, id: messageId }]);
		} catch (err) {
			this.logger.error("Failed to send WhatsApp read receipt", {
				error: err,
				recipientPnJid: replyTo,
				messageId,
			});
			throw err;
		}
	}

	async sendTypingIndicator(replyTo: string, state: TypingState): Promise<void> {
		const socket = this.connectionManager.getSocket();
		if (!socket) {
			throw new Error("WhatsApp socket is not connected");
		}

		const presence = state === "typing" ? "composing" : "paused";
		try {
			await socket.sendPresenceUpdate(presence, replyTo);
		} catch (err) {
			this.logger.error("Failed to send WhatsApp presence update", {
				error: err,
				recipientPnJid: replyTo,
				presence,
			});
			throw err;
		}
	}

	async sendReaction(replyTo: string, messageId: string, reaction: string): Promise<void> {
		await this.transmitReaction(replyTo, messageId, reaction);
	}

	async clearReaction(replyTo: string, messageId: string): Promise<void> {
		await this.transmitReaction(replyTo, messageId, "");
	}

	private async transmitReaction(
		replyTo: string,
		messageId: string,
		reaction: string,
	): Promise<void> {
		const socket = this.connectionManager.getSocket();
		if (!socket) {
			throw new Error("WhatsApp socket is not connected");
		}

		try {
			await socket.sendMessage(replyTo, {
				react: {
					text: reaction,
					key: { remoteJid: replyTo, id: messageId },
				},
			});
		} catch (err) {
			this.logger.error("Failed to send WhatsApp reaction", {
				error: err,
				recipientPnJid: replyTo,
				messageId,
				reaction,
			});
			throw err;
		}
	}
}
