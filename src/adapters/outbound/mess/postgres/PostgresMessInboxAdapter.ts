import { and, asc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { MessInboxJob } from "../../../../core/entities/MessInboxJob";
import { EnqueueMessJobParams, MessInboxPort } from "../../../../core/ports/MessInboxPort";
import { messInbox } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;
type MessInboxRow = typeof messInbox.$inferSelect;

export class PostgresMessInboxAdapter implements MessInboxPort {
	constructor(private readonly db: PgDb) {}

	async claimNextJob(_workerId: string): Promise<MessInboxJob | null> {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (this.db as any).transaction(async (tx: any) => {
			const [row] = await tx
				.select()
				.from(messInbox)
				.where(eq(messInbox.status, "queued"))
				.orderBy(asc(messInbox.sentAt))
				.limit(1)
				.for("update", { skipLocked: true });
			if (!row) return null;
			const nextAttempts = row.attemptCount + 1;
			await tx
				.update(messInbox)
				.set({ status: "processing", attemptCount: nextAttempts })
				.where(eq(messInbox.id, row.id));
			return this.mapToEntity({ ...row, status: "processing", attemptCount: nextAttempts });
		});
	}

	async markProcessing(jobId: string | number): Promise<boolean> {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = await (this.db as any)
			.update(messInbox)
			.set({ status: "processing" })
			.where(and(eq(messInbox.id, String(jobId)), eq(messInbox.status, "queued")))
			.returning({ id: messInbox.id });
		return res.length > 0;
	}

	async markCompleted(jobId: string | number): Promise<void> {
		await this.db
			.update(messInbox)
			.set({ status: "completed", processedAt: new Date() })
			.where(and(eq(messInbox.id, String(jobId)), eq(messInbox.status, "processing")));
	}

	async markFailed(jobId: string | number, _errorMessage: string): Promise<void> {
		await this.db
			.update(messInbox)
			.set({ status: "failed", processedAt: new Date() })
			.where(eq(messInbox.id, String(jobId)));
	}

	async requeueJob(jobId: string | number, attemptCount: number): Promise<void> {
		await this.db
			.update(messInbox)
			.set({ status: "queued", attemptCount, processedAt: null })
			.where(eq(messInbox.id, String(jobId)));
	}

	async enqueueJob(job: EnqueueMessJobParams): Promise<string> {
		const isText = job.messageType === "text";
		const payload = {
			id: job.messageId,
			sender: job.senderJid,
			sentAt: job.sentAt,
			messageType: job.messageType,
			textBody: job.textBody ?? null,
			mediaBuffer: isText ? null : (job.mediaBuffer ?? null),
			mediaMimeType: isText ? null : (job.mediaMimeType ?? null),
		};
		await this.db
			.insert(messInbox)
			.values({ ...payload, status: "queued", attemptCount: 0 })
			.onConflictDoUpdate({ target: messInbox.id, set: payload });
		return job.messageId;
	}

	async softDeleteByMessageId(messageId: string): Promise<void> {
		await this.db
			.update(messInbox)
			.set({ status: "deleted", deletedAt: new Date() })
			.where(eq(messInbox.id, messageId));
	}

	async getJobByMessageId(messageId: string): Promise<MessInboxJob | null> {
		const [row] = await this.db
			.select()
			.from(messInbox)
			.where(eq(messInbox.id, messageId))
			.limit(1);
		return row ? this.mapToEntity(row) : null;
	}

	private mapToEntity(row: MessInboxRow): MessInboxJob {
		const sentAt = row.sentAt instanceof Date ? row.sentAt : new Date(row.sentAt);
		return new MessInboxJob({ ...row, messageId: row.id, senderJid: row.sender, sentAt });
	}
}
