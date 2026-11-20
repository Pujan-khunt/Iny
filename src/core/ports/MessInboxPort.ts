import { MessInboxJob } from "../entities/MessInboxJob";

export interface EnqueueMessJobParams {
	messageId: string;
	senderJid: string;
	messageType: "text" | "media";
	textBody?: string | null;
	mediaBuffer?: Buffer | null;
	mediaMimeType?: string | null;
	mediaFilename?: string | null;
	sentAt: Date;
}

export interface MessInboxPort {
	claimNextJob(workerId: string): Promise<MessInboxJob | null>;
	markProcessing(jobId: string | number): Promise<boolean>;
	markCompleted(jobId: string | number): Promise<void>;
	markFailed(jobId: string | number, errorMessage: string): Promise<void>;
	requeueJob(jobId: string | number, attemptCount: number): Promise<void>;
	enqueueJob(job: EnqueueMessJobParams): Promise<string>;
	softDeleteByMessageId(messageId: string): Promise<void>;
	getJobByMessageId(messageId: string): Promise<MessInboxJob | null>;
}
