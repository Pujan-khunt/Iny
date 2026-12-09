import type { MessInboxJob } from "../entities/MessInboxJob";

interface BaseNewMessJob {
	readonly messageId: string;
	readonly senderJid: string;
	readonly sentAt: Date;
}

export interface NewTextMessJob extends BaseNewMessJob {
	readonly messageType: "text";
	readonly textBody: string;
}

export interface NewMediaMessJob extends BaseNewMessJob {
	readonly messageType: "media";
	readonly textBody?: string | null;
	readonly mediaBuffer: Buffer;
	readonly mediaMimeType: string;
}

export type NewMessJob = NewTextMessJob | NewMediaMessJob;

/** Outbound port for adding inbound mess jobs to the inbox and claiming queued work in FIFO order. */
export interface MessInboxPort {
	/** Adds an inbound message idempotently by `messageId` and returns its queue ID. */
	addJob(job: NewMessJob): Promise<string>;
	/** Atomically claims the oldest queued job in FIFO order, or returns `null` if none exist. */
	claimNextJob(): Promise<MessInboxJob | null>;
}
