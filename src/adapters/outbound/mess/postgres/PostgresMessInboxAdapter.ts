/**
 * PostgreSQL and Drizzle adapter implementing `MessInboxPort`.
 * Provides idempotent FIFO queueing (`mess_inbox`) and `SKIP LOCKED` worker claiming.
 */

import { and, asc, eq, gte, lt } from "drizzle-orm";
import type { MessInboxJob } from "../../../../core/entities/MessInboxJob";
import type { MessInboxPort, NewMessJob } from "../../../../core/ports/MessInboxPort";
import type { Database } from "../../databaseSchemas";
import { messInbox } from "./schema";

type MessInboxRow = typeof messInbox.$inferSelect;

/** Summary of orphaned `"processing"` rows recovered on worker startup. */
export interface StaleJobRecoveryResult {
	readonly requeued: number;
	readonly failed: number;
}

/** PostgreSQL implementation of `MessInboxPort` backed by the `mess_inbox` table. */
export class PostgresMessInboxAdapter implements MessInboxPort {
	constructor(private readonly db: Database) {}

	/**
	 * Enqueues an inbound message idempotently by `messageId`.
	 * Duplicate deliveries are ignored via `ON CONFLICT DO NOTHING` so queued, processing,
	 * or completed jobs are never reset by duplicate WhatsApp upsert events.
	 */
	async addJob(job: NewMessJob): Promise<string> {
		await this.db
			.insert(messInbox)
			.values(
				job.messageType === "text"
					? {
							id: job.messageId,
							sender: job.senderJid,
							sentAt: job.sentAt,
							messageType: "text",
							textBody: job.textBody,
							mediaBuffer: null,
							mediaMimeType: null,
							status: "queued",
							attemptCount: 0,
						}
					: {
							id: job.messageId,
							sender: job.senderJid,
							sentAt: job.sentAt,
							messageType: "media",
							textBody: job.textBody ?? null,
							mediaBuffer: job.mediaBuffer,
							mediaMimeType: job.mediaMimeType,
							status: "queued",
							attemptCount: 0,
						},
			)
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

	/**
	 * Requeues orphaned `"processing"` rows below `maxAttempts` back to `"queued"` and marks rows
	 * at or above `maxAttempts` as `"failed"` with `processedAt` populated.
	 */
	async recoverStaleProcessingJobs(maxAttempts = 3): Promise<StaleJobRecoveryResult> {
		return this.db.transaction(async (tx) => {
			const requeuedRows = await tx
				.update(messInbox)
				.set({ status: "queued" })
				.where(and(eq(messInbox.status, "processing"), lt(messInbox.attemptCount, maxAttempts)))
				.returning({ id: messInbox.id });

			const failedRows = await tx
				.update(messInbox)
				.set({ status: "failed", processedAt: new Date() })
				.where(and(eq(messInbox.status, "processing"), gte(messInbox.attemptCount, maxAttempts)))
				.returning({ id: messInbox.id });

			return {
				requeued: requeuedRows.length,
				failed: failedRows.length,
			};
		});
	}

	private mapToEntity(row: MessInboxRow): MessInboxJob {
		const base = {
			id: row.id,
			textBody: row.textBody,
			sentAt: row.sentAt instanceof Date ? row.sentAt : new Date(row.sentAt),
			attemptCount: row.attemptCount,
		};
		if (row.messageType === "media") {
			if (row.mediaBuffer === null || row.mediaMimeType === null) {
				throw new Error(`Corrupt media job ${row.id}: missing mediaBuffer or mediaMimeType`);
			}
			return {
				...base,
				messageType: "media",
				mediaBuffer: row.mediaBuffer,
				mediaMimeType: row.mediaMimeType,
			};
		}
		return {
			...base,
			messageType: "text",
		};
	}
}
