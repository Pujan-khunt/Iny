/**
 * PostgreSQL and Drizzle adapter implementing `MessInboxPort`.
 * Provides idempotent FIFO queueing (`mess_inbox`) and `SKIP LOCKED` worker claiming.
 */

import { asc, eq } from "drizzle-orm";
import { MessInboxJob } from "../../../../core/entities/MessInboxJob";
import { EnqueueMessJobParams, MessInboxPort } from "../../../../core/ports/MessInboxPort";
import type { Database } from "../../databaseSchemas";
import { messInbox } from "./schema";

type MessInboxRow = typeof messInbox.$inferSelect;

/** PostgreSQL implementation of `MessInboxPort` backed by the `mess_inbox` table. */
export class PostgresMessInboxAdapter implements MessInboxPort {
	constructor(private readonly db: Database) {}

	/**
	 * Enqueues an inbound message idempotently by `messageId`.
	 * Duplicate deliveries are ignored via `ON CONFLICT DO NOTHING` so queued, processing,
	 * or completed jobs are never reset by duplicate WhatsApp upsert events.
	 */
	async enqueueJob(job: EnqueueMessJobParams): Promise<string> {
		const isText = job.messageType === "text";
		await this.db
			.insert(messInbox)
			.values({
				id: job.messageId,
				sender: job.senderJid,
				sentAt: job.sentAt,
				messageType: job.messageType,
				textBody: job.textBody ?? null,
				mediaBuffer: isText ? null : (job.mediaBuffer ?? null),
				mediaMimeType: isText ? null : (job.mediaMimeType ?? null),
				status: "queued",
				attemptCount: 0,
			})
			.onConflictDoNothing({ target: messInbox.id });

		return job.messageId;
	}

	/**
	 * Atomically claims the oldest queued job (`ORDER BY sent_at ASC`) using
	 * `FOR UPDATE SKIP LOCKED`, transitions it to `"processing"`, and increments `attemptCount`.
	 */
	async claimNextJob(): Promise<MessInboxJob | null> {
		return this.db.transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(messInbox)
				.where(eq(messInbox.status, "queued"))
				.orderBy(asc(messInbox.sentAt))
				.limit(1)
				.for("update", { skipLocked: true });

			if (!row) return null;

			const attemptCount = row.attemptCount + 1;
			await tx
				.update(messInbox)
				.set({ status: "processing", attemptCount })
				.where(eq(messInbox.id, row.id));

			return this.mapToEntity({ ...row, status: "processing", attemptCount });
		});
	}

	private mapToEntity(row: MessInboxRow): MessInboxJob {
		return new MessInboxJob({
			id: row.id,
			senderJid: row.sender,
			messageType: row.messageType,
			textBody: row.textBody,
			mediaBuffer: row.mediaBuffer,
			mediaMimeType: row.mediaMimeType,
			sentAt: row.sentAt instanceof Date ? row.sentAt : new Date(row.sentAt),
			attemptCount: row.attemptCount,
			status: row.status,
		});
	}
}
