/** Domain-neutral typing indicator state for a direct chat. */
export type TypingState = "typing" | "paused";

/**
 * Outbound port for sending best-effort interactive chat feedback
 * (read receipts, typing indicators, and message reactions),
 * decoupled from transport-specific presence and reaction protocols.
 */
export interface MessageFeedbackPort {
	/** Marks an incoming message as read in the destination chat. */
	sendReadReceipt(replyTo: string, messageId: string): Promise<void>;

	/** Updates the typing indicator state in the destination chat. */
	sendTypingIndicator(replyTo: string, state: TypingState): Promise<void>;

	/** Applies an emoji reaction to a specific incoming message. */
	sendReaction(replyTo: string, messageId: string, reaction: string): Promise<void>;

	/** Removes the bot's reaction from a specific incoming message. */
	clearReaction(replyTo: string, messageId: string): Promise<void>;
}
