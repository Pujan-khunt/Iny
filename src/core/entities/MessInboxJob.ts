/**
 * Pure domain entity representing a claimed WhatsApp food announcement or menu job
 * from `mess_inbox` for asynchronous pipeline processing.
 */

interface BaseMessInboxJob {
	readonly id: string;
	readonly textBody: string | null;
	readonly sentAt: Date;
	readonly attemptCount: number;
}

export interface TextMessInboxJob extends BaseMessInboxJob {
	readonly messageType: "text";
}

export interface MediaMessInboxJob extends BaseMessInboxJob {
	readonly messageType: "media";
	readonly mediaBuffer: Buffer;
	readonly mediaMimeType: string;
}

export type MessInboxJob = TextMessInboxJob | MediaMessInboxJob;
