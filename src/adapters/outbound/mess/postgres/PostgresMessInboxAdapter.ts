/**
 * PostgreSQL and Drizzle adapter implementing `MessInboxPort`.
 * Provides idempotent FIFO queueing (`mess_inbox`), `SKIP LOCKED` worker claiming,
 * and startup recovery for orphaned `"processing"` jobs.
 */

import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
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

function mapRowToJob(row: MessInboxRow): MessInboxJob {
	const base = {
		id: row.id,
		textBody: row.textBody,
		sentAt: row.sentAt,
		attemptCount: row.attemptCount,
	};
	if (row.messageType === "media") {
		// chk_mess_inbox_payload enforces non-null media columns in SQL; narrow explicitly for TypeScript.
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

/** PostgreSQL implementation of `MessInboxPort` backed by the `mess_inbox` table. */
export class PostgresMessInboxAdapter implements MessInboxPort {
	constructor(private readonly db: Database) {}

	/**
	 * Enqueues an inbound message idempotently by `messageId`.
	 * Duplicate deliveries are ignored via `ON CONFLICT DO NOTHING` so queued, processing,
	 * or completed jobs are never reset by duplicate WhatsApp upsert events.
	 */
	async addJob(job: NewMessJob): Promise<string> {
		const baseValues = {
			id: job.messageId,
			sender: job.senderJid,
			sentAt: job.sentAt,
			status: "queued" as const,
			attemptCount: 0,
		};
		const values =
			job.messageType === "text"
				? {
						...baseValues,
						messageType: "text" as const,
						textBody: job.textBody,
						mediaBuffer: null,
						mediaMimeType: null,
					}
				: {
						...baseValues,
						messageType: "media" as const,
						textBody: job.textBody ?? null,
						mediaBuffer: job.mediaBuffer,
						mediaMimeType: job.mediaMimeType,
					};

		await this.db.insert(messInbox).values(values).onConflictDoNothing({ target: messInbox.id });
		return job.messageId;
	}

	/**
	 * Atomically claims the oldest unlocked queued job (`ORDER BY sent_at, received_at, id`)
	 * using `FOR UPDATE SKIP LOCKED`, transitions it to `"processing"`, and increments `attemptCount`.
	 */
	async claimNextJob(): Promise<MessInboxJob | null> {
		const nextQueuedJob = this.db
			.select({ id: messInbox.id })
			.from(messInbox)
			.where(eq(messInbox.status, "queued"))
			.orderBy(asc(messInbox.sentAt), asc(messInbox.receivedAt), asc(messInbox.id))
			.limit(1)
			.for("update", { skipLocked: true });

		const [row] = await this.db
			.update(messInbox)
			.set({
				status: "processing",
				attemptCount: sql`${messInbox.attemptCount} + 1`,
			})
			.where(inArray(messInbox.id, nextQueuedJob))
			.returning();

		if (!row) {
			return null;
		}
		return mapRowToJob(row);
	}

	/**
	 * Requeues orphaned `"processing"` rows below `maxAttempts` back to `"queued"` and marks rows
	 * at or above `maxAttempts` as `"failed"` with `processedAt` populated.
	 */
	async recoverStaleProcessingJobs(maxAttempts = 3): Promise<StaleJobRecoveryResult> {
		if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
			throw new RangeError("maxAttempts must be a positive safe integer");
		}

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
}
