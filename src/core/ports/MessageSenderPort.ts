/** Outbound port for delivering text replies to a chat destination. */
export interface MessageSenderPort {
	/** Sends a text reply to `replyTo`, throwing if transport delivery fails. */
	sendMessage(replyTo: string, content: string): Promise<void>;
}
