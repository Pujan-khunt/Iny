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
	markProcessing(jobId: number): Promise<boolean>;
	markCompleted(jobId: number): Promise<void>;
	markFailed(jobId: number, errorMessage: string): Promise<void>;
	requeueJob(jobId: number, attemptCount: number): Promise<void>;
	enqueueJob(job: EnqueueMessJobParams): Promise<number>;
	softDeleteByMessageId(messageId: string): Promise<void>;
	getJobByMessageId(messageId: string): Promise<MessInboxJob | null>;
}
