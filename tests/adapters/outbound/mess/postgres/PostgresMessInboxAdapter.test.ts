import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresMessInboxAdapter } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { messInbox } from "../../../../../src/adapters/outbound/mess/postgres/schema";
import { MessInboxJob } from "../../../../../src/core/entities/MessInboxJob";
import { createPostgresTestDb } from "../../../../helpers/postgresTestDb";

describe("PostgresMessInboxAdapter", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const adapter = new PostgresMessInboxAdapter(db);

	beforeEach(async () => {
		await sqlClient`TRUNCATE TABLE mess_inbox RESTART IDENTITY CASCADE`;
	});

	afterAll(async () => {
		await close();
	});

	describe("enqueueJob", () => {
		it("enqueues a text job with null media columns so it satisfies payload constraints", async () => {
			const sentAt = new Date("2026-11-20T10:00:00.000Z");
			const id = await adapter.enqueueJob({
				messageId: "msg_text_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Today lunch changed to Paneer Butter Masala",
				mediaBuffer: Buffer.from("should-be-ignored-for-text"),
				mediaMimeType: "image/png",
				sentAt,
			});

			expect(id).toBe("msg_text_01");

			const rows = await db.select().from(messInbox).where(eq(messInbox.id, "msg_text_01"));
			expect(rows).toHaveLength(1);
			expect(rows[0]).toMatchObject({
				id: "msg_text_01",
				sender: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Today lunch changed to Paneer Butter Masala",
				mediaBuffer: null,
				mediaMimeType: null,
				status: "queued",
				attemptCount: 0,
			});
			expect(rows[0]?.sentAt.toISOString()).toBe(sentAt.toISOString());
		});

		it("enqueues a media job with binary buffer and mime type", async () => {
			const sentAt = new Date("2026-11-20T10:05:00.000Z");
			const buffer = Buffer.from("pdf-binary-content");
			const id = await adapter.enqueueJob({
				messageId: "msg_media_01",
				senderJid: "caterer@s.whatsapp.net",
				messageType: "media",
				textBody: "Weekly menu attached",
				mediaBuffer: buffer,
				mediaMimeType: "application/pdf",
				sentAt,
			});

			expect(id).toBe("msg_media_01");

			const rows = await db.select().from(messInbox).where(eq(messInbox.id, "msg_media_01"));
			expect(rows).toHaveLength(1);
			expect(rows[0]?.messageType).toBe("media");
			expect(rows[0]?.mediaMimeType).toBe("application/pdf");
			expect(rows[0]?.mediaBuffer?.equals(buffer)).toBe(true);
		});

		it("ignores duplicate messageId deliveries via ON CONFLICT DO NOTHING without mutating existing state", async () => {
			const sentAt = new Date("2026-11-20T10:00:00.000Z");
			await adapter.enqueueJob({
				messageId: "msg_dup_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Original announcement",
				sentAt,
			});

			const claimed = await adapter.claimNextJob();
			expect(claimed?.status).toBe("processing");
			expect(claimed?.attemptCount).toBe(1);

			const duplicateId = await adapter.enqueueJob({
				messageId: "msg_dup_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Redelivered text",
				sentAt,
			});

			expect(duplicateId).toBe("msg_dup_01");
			const rows = await db.select().from(messInbox).where(eq(messInbox.id, "msg_dup_01"));
			expect(rows).toHaveLength(1);
			expect(rows[0]?.textBody).toBe("Original announcement");
			expect(rows[0]?.status).toBe("processing");
			expect(rows[0]?.attemptCount).toBe(1);
		});
	});

	describe("claimNextJob", () => {
		it("claims queued messages strictly in FIFO order by sent_at and skips completed or failed rows", async () => {
			const earliest = new Date("2026-11-20T07:00:00.000Z");
			const early = new Date("2026-11-20T08:00:00.000Z");
			const late = new Date("2026-11-20T09:00:00.000Z");

			await db.insert(messInbox).values({
				id: "msg_completed",
				sender: "admin@s.whatsapp.net",
				sentAt: earliest,
				messageType: "text",
				textBody: "Already processed",
				status: "completed",
				attemptCount: 1,
			});

			await adapter.enqueueJob({
				messageId: "msg_late",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Later message",
				sentAt: late,
			});

			await adapter.enqueueJob({
				messageId: "msg_early",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Earlier message",
				sentAt: early,
			});

			const firstClaim = await adapter.claimNextJob();
			expect(firstClaim).toBeInstanceOf(MessInboxJob);
			expect(firstClaim?.id).toBe("msg_early");
			expect(firstClaim?.status).toBe("processing");
			expect(firstClaim?.attemptCount).toBe(1);

			const secondClaim = await adapter.claimNextJob();
			expect(secondClaim?.id).toBe("msg_late");
			expect(secondClaim?.status).toBe("processing");
			expect(secondClaim?.attemptCount).toBe(1);

			const thirdClaim = await adapter.claimNextJob();
			expect(thirdClaim).toBeNull();
		});

		it("returns null when no queued jobs exist", async () => {
			const claim = await adapter.claimNextJob();
			expect(claim).toBeNull();
		});
	});

	describe("recoverStaleProcessingJobs", () => {
		it("requeues orphaned processing jobs under maxAttempts, fails exhausted ones, and leaves other statuses untouched", async () => {
			const sentAt = new Date("2026-11-20T09:00:00.000Z");
			await db.insert(messInbox).values([
				{
					id: "msg_proc_retryable",
					sender: "admin@s.whatsapp.net",
					sentAt,
					messageType: "text",
					textBody: "Interrupted at attempt 1",
					status: "processing",
					attemptCount: 1,
				},
				{
					id: "msg_proc_exhausted",
					sender: "admin@s.whatsapp.net",
					sentAt,
					messageType: "text",
					textBody: "Interrupted at attempt 3",
					status: "processing",
					attemptCount: 3,
				},
				{
					id: "msg_already_queued",
					sender: "admin@s.whatsapp.net",
					sentAt,
					messageType: "text",
					textBody: "Still queued",
					status: "queued",
					attemptCount: 0,
				},
				{
					id: "msg_already_completed",
					sender: "admin@s.whatsapp.net",
					sentAt,
					messageType: "text",
					textBody: "Done",
					status: "completed",
					attemptCount: 1,
				},
			]);

			const result = await adapter.recoverStaleProcessingJobs(3);
			expect(result).toEqual({ requeued: 1, failed: 1 });

			const rows = await db.select().from(messInbox);
			const byId = new Map(rows.map((row) => [row.id, row]));

			expect(byId.get("msg_proc_retryable")?.status).toBe("queued");
			expect(byId.get("msg_proc_retryable")?.attemptCount).toBe(1);

			expect(byId.get("msg_proc_exhausted")?.status).toBe("failed");
			expect(byId.get("msg_proc_exhausted")?.processedAt).toBeInstanceOf(Date);

			expect(byId.get("msg_already_queued")?.status).toBe("queued");
			expect(byId.get("msg_already_completed")?.status).toBe("completed");
		});
	});
});
