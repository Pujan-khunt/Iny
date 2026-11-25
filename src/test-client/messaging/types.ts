/**
 * Options for configuring the conversational reply awaiter.
 */
export interface AwaitReplyOptions {
	sentMessageId: string;
	sentTimestamp: Date;
	timeoutMs?: number;
}

/**
 * Full evidence envelope returned upon successful receipt of bot response.
 */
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

/**
 * Internal tracking record for an active reply awaiter.
 */
export interface PendingAwaiter {
	options: AwaitReplyOptions;
	resolve: (value: EvidenceEnvelope) => void;
	reject: (reason: Error) => void;
	timer: NodeJS.Timeout;
	reaction?: string;
}
