import { describe, it, expect, beforeEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { PostgresMessInboxAdapter } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { MessInboxJob } from "../../../../../src/core/entities/MessInboxJob";

describe("PostgresMessInboxAdapter", () => {
	let db: any;
	let adapter: PostgresMessInboxAdapter;

	beforeEach(() => {
		const memDb = newDb();
		memDb.public.none(`
			CREATE TYPE mess_inbox_status AS ENUM ('queued', 'processing', 'completed', 'failed', 'deleted');
			CREATE TYPE mess_inbox_message_type AS ENUM ('text', 'media');
			CREATE TABLE mess_inbox (
				id VARCHAR(64) PRIMARY KEY,
				sender VARCHAR(128) NOT NULL,
				sent_at TIMESTAMPTZ NOT NULL,
				received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				processed_at TIMESTAMPTZ,
				edited_at TIMESTAMPTZ,
				deleted_at TIMESTAMPTZ,
				status mess_inbox_status NOT NULL DEFAULT 'queued',
				attempt_count INTEGER NOT NULL DEFAULT 0,
				message_type mess_inbox_message_type NOT NULL,
				text_body TEXT,
				media_buffer BYTEA,
				media_mime_type VARCHAR(128)
			);
		`);

		const { Pool } = memDb.adapters.createPg();
		const pool = new Pool();
		const origQuery = pool.query.bind(pool);
		pool.query = async function (queryTextOrConfig: any, values: any, callback: any) {
			if (typeof queryTextOrConfig === "string") {
				queryTextOrConfig = queryTextOrConfig.replace(/for update skip locked/gi, "for update");
			} else if (typeof queryTextOrConfig === "object" && queryTextOrConfig?.text) {
				queryTextOrConfig.text = queryTextOrConfig.text.replace(
					/for update skip locked/gi,
					"for update",
				);
			}

			let isRowModeArray = false;
			if (typeof queryTextOrConfig === "object" && queryTextOrConfig !== null) {
				if (queryTextOrConfig.rowMode === "array") {
					isRowModeArray = true;
					delete queryTextOrConfig.rowMode;
				}
				delete queryTextOrConfig.types;
			}

			const result = await origQuery(queryTextOrConfig, values, callback);
			if (isRowModeArray && result && Array.isArray(result.rows)) {
				result.rows = result.rows.map((row: any) => Object.values(row));
			}
			return result;
		};

		db = drizzle(pool);
		adapter = new PostgresMessInboxAdapter(db);
	});

	describe("enqueueJob and getJobByMessageId", () => {
		it("enqueues a text job and retrieves it mapped to MessInboxJob", async () => {
			const sentAt = new Date("2026-11-20T10:00:00.000Z");
			const id = await adapter.enqueueJob({
				messageId: "msg_text_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Today lunch changed to Paneer Butter Masala",
				sentAt,
			});

			expect(id).toBe("msg_text_01");

			const job = await adapter.getJobByMessageId("msg_text_01");
			expect(job).toBeInstanceOf(MessInboxJob);
			expect(job).not.toBeNull();
			expect(job?.id).toBe("msg_text_01");
			expect(job?.messageId).toBe("msg_text_01");
			expect(job?.senderJid).toBe("admin@s.whatsapp.net");
			expect(job?.messageType).toBe("text");
			expect(job?.textBody).toBe("Today lunch changed to Paneer Butter Masala");
			expect(job?.mediaBuffer).toBeNull();
			expect(job?.mediaMimeType).toBeNull();
			expect(job?.status).toBe("queued");
			expect(job?.attemptCount).toBe(0);
			expect(job?.sentAt.toISOString()).toBe(sentAt.toISOString());
		});

		it("enqueues a media job with buffer payload", async () => {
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

			const job = await adapter.getJobByMessageId("msg_media_01");
			expect(job).not.toBeNull();
			expect(job?.messageType).toBe("media");
			expect(job?.mediaMimeType).toBe("application/pdf");
			expect(job?.mediaBuffer).toBeDefined();
		});

		it("upserts existing job on conflict id without failing", async () => {
			const sentAt = new Date("2026-11-20T10:00:00.000Z");
			await adapter.enqueueJob({
				messageId: "msg_dup_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Original caption",
				sentAt,
			});

			const updatedId = await adapter.enqueueJob({
				messageId: "msg_dup_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Updated caption via WhatsApp edit",
				sentAt,
			});

			expect(updatedId).toBe("msg_dup_01");
			const job = await adapter.getJobByMessageId("msg_dup_01");
			expect(job?.textBody).toBe("Updated caption via WhatsApp edit");
		});

		it("returns null when job messageId does not exist", async () => {
			const job = await adapter.getJobByMessageId("non_existent_id");
			expect(job).toBeNull();
		});
	});

	describe("claimNextJob", () => {
		it("claims queued messages strictly in FIFO order by sent_at", async () => {
			const early = new Date("2026-11-20T08:00:00.000Z");
			const late = new Date("2026-11-20T09:00:00.000Z");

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

			const firstClaim = await adapter.claimNextJob("worker_01");
			expect(firstClaim).not.toBeNull();
			expect(firstClaim?.id).toBe("msg_early");
			expect(firstClaim?.status).toBe("processing");
			expect(firstClaim?.attemptCount).toBe(1);

			const secondClaim = await adapter.claimNextJob("worker_01");
			expect(secondClaim).not.toBeNull();
			expect(secondClaim?.id).toBe("msg_late");
			expect(secondClaim?.status).toBe("processing");
			expect(secondClaim?.attemptCount).toBe(1);

			const thirdClaim = await adapter.claimNextJob("worker_01");
			expect(thirdClaim).toBeNull();
		});

		it("returns null when no queued jobs exist", async () => {
			const claim = await adapter.claimNextJob("worker_01");
			expect(claim).toBeNull();
		});
	});

	describe("markProcessing (CAS)", () => {
		it("transitions queued job to processing returning true", async () => {
			await adapter.enqueueJob({
				messageId: "msg_cas_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "CAS test",
				sentAt: new Date(),
			});

			const firstTry = await adapter.markProcessing("msg_cas_01");
			expect(firstTry).toBe(true);

			const secondTry = await adapter.markProcessing("msg_cas_01");
			expect(secondTry).toBe(false);
		});

		it("returns false for nonexistent job id", async () => {
			const result = await adapter.markProcessing("non_existent_id");
			expect(result).toBe(false);
		});
	});

	describe("markCompleted", () => {
		it("transitions processing job to completed", async () => {
			await adapter.enqueueJob({
				messageId: "msg_comp_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Completion test",
				sentAt: new Date(),
			});

			await adapter.claimNextJob("worker_01");
			await adapter.markCompleted("msg_comp_01");

			const job = await adapter.getJobByMessageId("msg_comp_01");
			expect(job?.status).toBe("completed");
		});
	});

	describe("markFailed", () => {
		it("transitions job to failed state with processed timestamp", async () => {
			await adapter.enqueueJob({
				messageId: "msg_fail_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Fail test",
				sentAt: new Date(),
			});

			await adapter.claimNextJob("worker_01");
			await adapter.markFailed("msg_fail_01", "Extraction parse error");

			const job = await adapter.getJobByMessageId("msg_fail_01");
			expect(job?.status).toBe("failed");
		});
	});

	describe("requeueJob", () => {
		it("resets job status to queued with updated attempt count", async () => {
			await adapter.enqueueJob({
				messageId: "msg_req_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Requeue test",
				sentAt: new Date(),
			});

			await adapter.claimNextJob("worker_01");
			await adapter.requeueJob("msg_req_01", 2);

			const job = await adapter.getJobByMessageId("msg_req_01");
			expect(job?.status).toBe("queued");
			expect(job?.attemptCount).toBe(2);

			const reclaimed = await adapter.claimNextJob("worker_01");
			expect(reclaimed?.id).toBe("msg_req_01");
			expect(reclaimed?.attemptCount).toBe(3);
		});
	});

	describe("softDeleteByMessageId", () => {
		it("soft deletes a job by updating status to deleted", async () => {
			await adapter.enqueueJob({
				messageId: "msg_del_01",
				senderJid: "admin@s.whatsapp.net",
				messageType: "text",
				textBody: "Delete test",
				sentAt: new Date(),
			});

			await adapter.softDeleteByMessageId("msg_del_01");

			const job = await adapter.getJobByMessageId("msg_del_01");
			expect(job?.status).toBe("deleted");

			const claim = await adapter.claimNextJob("worker_01");
			expect(claim).toBeNull();
		});
	});
});
