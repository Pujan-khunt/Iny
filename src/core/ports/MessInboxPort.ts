/**
 * Pure core outbound port for enqueuing incoming WhatsApp food messages into
 * the durable inbox queue and atomically claiming the next queued job for processing.
 */

import { MessInboxJob } from "../entities/MessInboxJob";

/** Payload for enqueuing an inbound WhatsApp message or media notice into the inbox. */
export interface EnqueueMessJobParams {
	messageId: string;
	senderJid: string;
	messageType: "text" | "media";
	textBody?: string | null;
	mediaBuffer?: Buffer | null;
	mediaMimeType?: string | null;
	sentAt: Date;
}

/** Summary of orphaned `"processing"` rows recovered on worker startup. */
export interface StaleJobRecoveryResult {
	readonly requeued: number;
	readonly failed: number;
}

/** Outbound port for inbox enqueueing and worker job claiming. */
export interface MessInboxPort {
	/** Enqueues a message idempotently by `messageId` and returns its queue ID. */
	enqueueJob(job: EnqueueMessJobParams): Promise<string>;
	/** Atomically claims the oldest queued job in FIFO order, or returns `null` if none exist. */
	claimNextJob(): Promise<MessInboxJob | null>;
	/** Recovers orphaned `"processing"` rows after a worker restart or crash. */
	recoverStaleProcessingJobs(maxAttempts?: number): Promise<StaleJobRecoveryResult>;
}
