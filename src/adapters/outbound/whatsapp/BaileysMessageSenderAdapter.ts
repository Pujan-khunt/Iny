/**
 * Outbound WhatsApp adapter implementing `MessageSenderPort` over an active Baileys socket.
 * Bubbles transport errors to the caller so use cases own delivery error logging.
 */
import type { MessageSenderPort } from "../../../core/ports/MessageSenderPort";

export interface BaileysTextSocket {
	sendMessage(jid: string, content: { text: string }): Promise<unknown>;
}

export interface BaileysTextSocketProvider {
	getSocket(): BaileysTextSocket | null;
}

export class BaileysMessageSenderAdapter implements MessageSenderPort {
	constructor(private readonly socketProvider: BaileysTextSocketProvider) {}

	async sendMessage(replyTo: string, content: string): Promise<void> {
		const socket = this.socketProvider.getSocket();
		if (!socket) {
			throw new Error("WhatsApp socket is not connected");
		}
		await socket.sendMessage(replyTo, { text: content });
	}
}
