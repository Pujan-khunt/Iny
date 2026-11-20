import { describe, it, expect, beforeEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { PostgresMessAdmissionCommitterAdapter } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessAdmissionCommitterAdapter";
import { MessInboxJob } from "../../../../../src/core/entities/MessInboxJob";
import { PipelineContext } from "../../../../../src/core/entities/PipelineContext";
import {
	messInbox,
	messMeals,
	messAnnouncements,
	messAudits,
	messAuditSteps,
} from "../../../../../src/adapters/outbound/mess/postgres/schema";

describe("PostgresMessAdmissionCommitterAdapter", () => {
	let db: any;
	let adapter: PostgresMessAdmissionCommitterAdapter;

	beforeEach(() => {
		const memDb = newDb();
		memDb.public.none(`
			CREATE TYPE mess_inbox_status AS ENUM ('queued', 'processing', 'completed', 'failed', 'deleted');
			CREATE TYPE mess_inbox_message_type AS ENUM ('text', 'media');
			CREATE TYPE mess_slot AS ENUM ('breakfast', 'lunch', 'dinner');
			CREATE TYPE mess_vendor AS ENUM ('cheftalk_regular', 'cheftalk_jain', 'tcb');
			CREATE TYPE mess_meal_status AS ENUM ('active', 'superseded', 'deleted');
			CREATE TYPE mess_ingestion_outcome AS ENUM ('accepted', 'rejected', 'failed');
			CREATE TYPE mess_ingestion_phase AS ENUM ('classify', 'extract', 'verify', 'repair', 'gate');
			CREATE TYPE mess_classification AS ENUM ('menu', 'announcement', 'unsupported');
			CREATE TYPE mess_announcement_type AS ENUM ('location_split', 'timing_adjustment', 'dish_update', 'meal_swap');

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

			CREATE TABLE mess_meals (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor NOT NULL,
				items TEXT[] NOT NULL,
				status mess_meal_status NOT NULL DEFAULT 'active',
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				retired_at TIMESTAMPTZ,
				superseded_by VARCHAR(64) REFERENCES mess_inbox(id)
			);

			CREATE TABLE mess_announcements (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor,
				announcement_type mess_announcement_type NOT NULL,
				details JSONB NOT NULL,
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				deleted_at TIMESTAMPTZ
			);

			CREATE TABLE mess_audits (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				outcome mess_ingestion_outcome NOT NULL,
				classification mess_classification,
				terminal_phase mess_ingestion_phase NOT NULL,
				input_text TEXT,
				started_at TIMESTAMPTZ NOT NULL,
				processed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				total_duration_ms INTEGER NOT NULL,
				total_cost_usd NUMERIC(12, 8) NOT NULL,
				error_message TEXT
			);

			CREATE TABLE prompt_versions (
				id SERIAL PRIMARY KEY,
				subsystem VARCHAR(64) NOT NULL,
				name VARCHAR(64) NOT NULL,
				version INTEGER NOT NULL,
				sha256 VARCHAR(64) NOT NULL,
				content TEXT NOT NULL,
				changelog TEXT[] NOT NULL,
				created_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);

			CREATE TABLE mess_audit_steps (
				id BIGSERIAL PRIMARY KEY,
				audit_id BIGINT NOT NULL REFERENCES mess_audits(id) ON DELETE CASCADE,
				step_number INTEGER NOT NULL,
				step_name mess_ingestion_phase NOT NULL,
				prompt_version_id INTEGER NOT NULL REFERENCES prompt_versions(id),
				model VARCHAR(64) NOT NULL,
				started_at TIMESTAMPTZ NOT NULL,
				finished_at TIMESTAMPTZ NOT NULL,
				duration_ms INTEGER,
				cached_prompt_tokens INTEGER NOT NULL DEFAULT 0,
				uncached_prompt_tokens INTEGER NOT NULL DEFAULT 0,
				reasoning_tokens INTEGER NOT NULL DEFAULT 0,
				output_tokens INTEGER NOT NULL DEFAULT 0,
				total_tokens INTEGER,
				cost_usd NUMERIC(12, 8) NOT NULL,
				finish_reason VARCHAR(32) NOT NULL,
				response_content TEXT NOT NULL,
				reasoning_content TEXT
			);

			INSERT INTO prompt_versions (id, subsystem, name, version, sha256, content, changelog)
			VALUES (1, 'mess_ingestion', 'test_prompt', 1, 'sha_dummy', 'content', ARRAY['init']);
		`);

		const { Pool } = memDb.adapters.createPg();
		const pool = new Pool();
		const origQuery = pool.query.bind(pool);
		pool.query = async function (queryTextOrConfig: any, values: any, callback: any) {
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
		adapter = new PostgresMessAdmissionCommitterAdapter(db);
	});

	function createJob(props: {
		id: string;
		status?: "queued" | "processing" | "completed" | "failed";
		attemptCount?: number;
		textBody?: string;
	}): MessInboxJob {
		return new MessInboxJob({
			id: props.id,
			messageId: props.id,
			senderJid: "admin@s.whatsapp.net",
			messageType: "text",
			textBody: props.textBody ?? "Menu update",
			mediaBuffer: null,
			mediaMimeType: null,
			sentAt: new Date("2026-11-20T10:00:00.000Z"),
			attemptCount: props.attemptCount ?? 1,
			status: props.status ?? "processing",
		});
	}

	async function insertInboxRow(job: MessInboxJob): Promise<void> {
		await db.insert(messInbox).values({
			id: String(job.id),
			sender: job.senderJid,
			sentAt: job.sentAt,
			status: job.status,
			attemptCount: job.attemptCount,
			messageType: job.messageType,
			textBody: job.textBody,
		});
	}

	describe("commitAdmission", () => {
		it("atomically commits menu: pre-purges old rows, supersedes active slots, inserts active slots, audits, and completes inbox", async () => {
			const targetWamid = "wamid_menu_test";
			const job = createJob({ id: targetWamid, status: "processing" });
			await insertInboxRow(job);

			// Insert previous active slot that should be superseded
			const baselineWamid = "wamid_baseline";
			await insertInboxRow(createJob({ id: baselineWamid, status: "completed" }));
			await db.insert(messMeals).values({
				messageId: baselineWamid,
				mealDate: "2026-11-21",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Old Dal", "Old Rice"],
				status: "active",
			});

			// Insert an old meal row with targetWamid to verify pre-purge on re-processing
			await db.insert(messMeals).values({
				messageId: targetWamid,
				mealDate: "2026-11-20",
				mealSlot: "breakfast",
				vendor: "cheftalk_regular",
				items: ["Stale Poha"],
				status: "active",
			});

			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [
					{
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						items: ["Paneer Butter Masala", "Jeera Rice"],
					},
					{ mealDate: "2026-11-21", mealSlot: "dinner", items: ["Aloo Gobi", "Roti"] },
				],
			};
			ctx.accumulator.recordStep({
				stepNumber: 0,
				stepName: "classify",
				promptVersionId: 1,
				model: "deepseek-v4",
				startedAt: new Date("2026-11-20T10:00:00.000Z"),
				finishedAt: new Date("2026-11-20T10:00:01.000Z"),
				cachedPromptTokens: 100,
				uncachedPromptTokens: 200,
				reasoningTokens: 50,
				outputTokens: 50,
				costUsd: 0.00015,
				finishReason: "stop",
				responseContent: '{"kind":"menu"}',
			});

			await adapter.commitAdmission(ctx);

			// Verify old row with targetWamid was purged and replaced
			const staleRows = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.mealDate, "2026-11-20"));
			expect(staleRows).toHaveLength(0);

			// Verify baseline slot was superseded
			const baselineRows = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.messageId, baselineWamid));
			expect(baselineRows).toHaveLength(1);
			expect(baselineRows[0].status).toBe("superseded");
			expect(baselineRows[0].supersededBy).toBe(targetWamid);
			expect(baselineRows[0].retiredAt).not.toBeNull();

			// Verify newly inserted active slots
			const newSlots = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.messageId, targetWamid));
			expect(newSlots).toHaveLength(2);
			expect(newSlots.every((s: any) => s.status === "active")).toBe(true);

			// Verify audit ledger
			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0].outcome).toBe("accepted");
			expect(audits[0].classification).toBe("menu");
			expect(audits[0].terminalPhase).toBe("gate");
			expect(Number(audits[0].totalCostUsd)).toBeCloseTo(0.00015, 5);

			// Verify waterfall telemetry steps
			const steps = await db
				.select()
				.from(messAuditSteps)
				.where(eq(messAuditSteps.auditId, audits[0].id));
			expect(steps).toHaveLength(1);
			expect(steps[0].stepName).toBe("classify");
			expect(steps[0].model).toBe("deepseek-v4");

			// Verify inbox completion
			const inboxRows = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inboxRows[0].status).toBe("completed");
			expect(inboxRows[0].processedAt).not.toBeNull();
		});

		it("atomically commits operational announcements including reciprocal swap rows", async () => {
			const targetWamid = "wamid_ann_test";
			const job = createJob({ id: targetWamid, status: "processing" });
			await insertInboxRow(job);

			// Insert old announcement to verify pre-purge
			await db.insert(messAnnouncements).values({
				messageId: targetWamid,
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				vendor: null,
				announcementType: "dish_update",
				details: { changeType: "addition", addedItem: "Gulab Jamun" },
			});

			const ctx = new PipelineContext(job);
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: null,
						details: { peerDate: "2026-11-23", peerSlot: "dinner", reason: "Chhath Puja" },
					},
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-23",
						mealSlot: "dinner",
						vendor: null,
						details: { peerDate: "2026-11-22", peerSlot: "dinner", reason: "Chhath Puja" },
					},
				],
			};

			await adapter.commitAdmission(ctx);

			const announcements = await db
				.select()
				.from(messAnnouncements)
				.where(eq(messAnnouncements.messageId, targetWamid));
			expect(announcements).toHaveLength(2);
			expect(announcements[0].announcementType).toBe("meal_swap");
			expect(announcements[1].announcementType).toBe("meal_swap");
			expect(announcements[0].mealDate).toBe("2026-11-22");
			expect(announcements[1].mealDate).toBe("2026-11-23");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0].status).toBe("completed");
		});
	});

	describe("commitRejection", () => {
		it("commits fast-exit noise rejection: audit outcome rejected and inbox completed", async () => {
			const targetWamid = "wamid_noise_test";
			const job = createJob({ id: targetWamid, status: "processing" });
			await insertInboxRow(job);

			const ctx = new PipelineContext(job);
			ctx.classification = "unsupported";
			ctx.accumulator.recordStep({
				stepNumber: 0,
				stepName: "classify",
				promptVersionId: 1,
				model: "deepseek-v4",
				startedAt: new Date("2026-11-20T10:00:00.000Z"),
				finishedAt: new Date("2026-11-20T10:00:01.000Z"),
				cachedPromptTokens: 50,
				uncachedPromptTokens: 100,
				outputTokens: 20,
				costUsd: 0.00008,
				finishReason: "stop",
				responseContent: '{"kind":"noise"}',
			});

			await adapter.commitRejection(ctx, "Noise message rejected");

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0].outcome).toBe("rejected");
			expect(audits[0].classification).toBe("unsupported");
			expect(audits[0].terminalPhase).toBe("classify");
			expect(audits[0].errorMessage).toBe("Noise message rejected");

			const steps = await db
				.select()
				.from(messAuditSteps)
				.where(eq(messAuditSteps.auditId, audits[0].id));
			expect(steps).toHaveLength(1);

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0].status).toBe("completed");
			expect(inbox[0].processedAt).not.toBeNull();
		});
	});

	describe("commitTerminalFailure", () => {
		it("commits unfixable terminal failure with terminal_phase = verify and inbox failed", async () => {
			const targetWamid = "wamid_fail_unfixable";
			const job = createJob({ id: targetWamid, status: "processing" });
			await insertInboxRow(job);

			const ctx = new PipelineContext(job);
			ctx.verificationStatus = "unfixable";

			await adapter.commitTerminalFailure(ctx, "Unfixable hallucination error");

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0].outcome).toBe("failed");
			expect(audits[0].terminalPhase).toBe("verify");
			expect(audits[0].errorMessage).toBe("Unfixable hallucination error");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0].status).toBe("failed");
			expect(inbox[0].processedAt).not.toBeNull();
		});

		it("commits gate invariant terminal failure with terminal_phase = gate and inbox failed", async () => {
			const targetWamid = "wamid_fail_gate";
			const job = createJob({ id: targetWamid, status: "processing" });
			await insertInboxRow(job);

			const ctx = new PipelineContext(job);
			ctx.verificationStatus = null;

			await adapter.commitTerminalFailure(ctx, "Gate validation failed: empty dishes");

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0].outcome).toBe("failed");
			expect(audits[0].terminalPhase).toBe("gate");
			expect(audits[0].errorMessage).toBe("Gate validation failed: empty dishes");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0].status).toBe("failed");
		});
	});

	describe("retryJob", () => {
		it("updates inbox row status to queued and increments attemptCount without writing audits", async () => {
			const targetWamid = "wamid_retry_test";
			const job = createJob({ id: targetWamid, status: "processing", attemptCount: 2 });
			await insertInboxRow(job);

			const ctx = new PipelineContext(job);

			await adapter.retryJob(ctx);

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0].status).toBe("queued");
			expect(inbox[0].attemptCount).toBe(2);

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(0);
		});
	});
});
