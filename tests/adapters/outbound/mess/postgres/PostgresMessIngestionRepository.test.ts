import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresMessIngestionRepository } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessIngestionRepository";
import { promptVersions } from "../../../../../src/adapters/outbound/prompt-registry/postgres/schema";
import {
	messAnnouncements,
	messAuditSteps,
	messAudits,
	messInbox,
	messMeals,
} from "../../../../../src/adapters/outbound/mess/postgres/schema";
import type { MessInboxJob } from "../../../../../src/core/entities/MessInboxJob";
import { createPostgresTestDb } from "../../../../helpers/postgresTestDb";

describe("PostgresMessIngestionRepository", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const repository = new PostgresMessIngestionRepository(db);
	let promptVersionId: number;

	beforeEach(async () => {
		await sqlClient`TRUNCATE TABLE mess_inbox, prompt_versions RESTART IDENTITY CASCADE`;
		const [prompt] = await db
			.insert(promptVersions)
			.values({
				subsystem: "mess_ingestion",
				name: "test_prompt",
				version: 1,
				sha256: "sha_dummy",
				content: "content",
				changelog: ["init"],
			})
			.returning({ id: promptVersions.id });
		promptVersionId = prompt!.id;
	});

	afterAll(async () => {
		await close();
	});

	function createJob(props: {
		id: string;
		attemptCount?: number;
		textBody?: string;
	}): MessInboxJob {
		return {
			id: props.id,
			messageType: "text",
			textBody: props.textBody ?? "Menu update",
			sentAt: new Date("2026-11-20T10:00:00.000Z"),
			attemptCount: props.attemptCount ?? 1,
		};
	}

	async function insertInboxRow(
		job: MessInboxJob,
		status: "queued" | "processing" | "completed" | "failed" = "processing",
	): Promise<void> {
		await db.insert(messInbox).values({
			id: job.id,
			sender: "admin@s.whatsapp.net",
			sentAt: job.sentAt,
			status,
			attemptCount: job.attemptCount,
			messageType: job.messageType,
			textBody: job.textBody,
		});
	}

	describe("accepted_menu & accepted_announcements", () => {
		it("atomically commits menu: pre-purges old rows, supersedes active slots, inserts active slots, audits, and completes inbox", async () => {
			const targetWamid = "wamid_menu_test";
			const job = createJob({ id: targetWamid });
			await insertInboxRow(job);

			// Insert previous active slot that should be superseded
			const baselineWamid = "wamid_baseline";
			await insertInboxRow(createJob({ id: baselineWamid }), "completed");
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

			await repository.recordOutcome({
				kind: "accepted_menu",
				messageId: targetWamid,
				meals: [
					{
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						items: ["Paneer Butter Masala", "Jeera Rice"],
					},
					{
						mealDate: "2026-11-21",
						mealSlot: "dinner",
						vendor: "cheftalk_regular",
						items: ["Aloo Gobi", "Roti"],
					},
				],
				audit: {
					classification: "menu",
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 1000,
					totalCostUsd: 0.00015,
					steps: [
						{
							stepNumber: 1,
							stepName: "classify",
							promptVersionId,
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
						},
					],
				},
			});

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
			expect(baselineRows[0]?.status).toBe("superseded");
			expect(baselineRows[0]?.supersededBy).toBe(targetWamid);
			expect(baselineRows[0]?.supersededAt).not.toBeNull();

			// Verify newly inserted active slots
			const newSlots = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.messageId, targetWamid));
			expect(newSlots).toHaveLength(2);
			expect(newSlots.every((s) => s.status === "active")).toBe(true);

			// Verify audit ledger
			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0]?.outcome).toBe("accepted");
			expect(audits[0]?.classification).toBe("menu");
			expect(audits[0]?.terminalPhase).toBe("gate");
			expect(Number(audits[0]?.totalCostUsd)).toBeCloseTo(0.00015, 5);

			// Verify waterfall telemetry steps
			const steps = await db
				.select()
				.from(messAuditSteps)
				.where(eq(messAuditSteps.auditId, audits[0]!.id));
			expect(steps).toHaveLength(1);
			expect(steps[0]?.stepName).toBe("classify");
			expect(steps[0]?.model).toBe("deepseek-v4");
			expect(steps[0]?.durationMs).toBe(1000);
			expect(steps[0]?.totalTokens).toBe(400);

			// Verify inbox completion
			const inboxRows = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inboxRows[0]?.status).toBe("completed");
			expect(inboxRows[0]?.processedAt).not.toBeNull();
		});

		it("atomically commits operational announcements including reciprocal swap rows", async () => {
			const targetWamid = "wamid_ann_test";
			const job = createJob({ id: targetWamid });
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

			await repository.recordOutcome({
				kind: "accepted_announcements",
				messageId: targetWamid,
				announcements: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: null,
						details: {
							swappedWithDate: "2026-11-23",
							swappedWithSlot: "dinner",
							reason: "Chhath Puja",
						},
					},
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-23",
						mealSlot: "dinner",
						vendor: null,
						details: {
							swappedWithDate: "2026-11-22",
							swappedWithSlot: "dinner",
							reason: "Chhath Puja",
						},
					},
				],
				audit: {
					classification: "announcement",
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 500,
					totalCostUsd: 0,
					steps: [],
				},
			});

			const announcements = await db
				.select()
				.from(messAnnouncements)
				.where(eq(messAnnouncements.messageId, targetWamid));
			expect(announcements).toHaveLength(2);
			expect(announcements[0]?.announcementType).toBe("meal_swap");
			expect(announcements[1]?.announcementType).toBe("meal_swap");
			expect(announcements[0]?.mealDate).toBe("2026-11-22");
			expect(announcements[1]?.mealDate).toBe("2026-11-23");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("completed");
		});

		it("persists null mealSlot honestly when an extracted announcement omits mealSlot", async () => {
			const targetWamid = "wamid_unslotted_dish_update";
			const job = createJob({
				id: targetWamid,
				textBody: "Cheftalk Students: Sevai Kheer will be served instead of Carrot Halwa today.",
			});
			await insertInboxRow(job);

			await repository.recordOutcome({
				kind: "accepted_announcements",
				messageId: targetWamid,
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-20",
						mealSlot: null,
						vendor: "cheftalk_regular",
						details: {
							changeType: "replacement",
							originalItem: "Carrot Halwa",
							newItem: "Sevai Kheer",
						},
					},
				],
				audit: {
					classification: "announcement",
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 300,
					totalCostUsd: 0,
					steps: [],
				},
			});

			const announcements = await db
				.select()
				.from(messAnnouncements)
				.where(eq(messAnnouncements.messageId, targetWamid));
			expect(announcements).toHaveLength(1);
			expect(announcements[0]?.mealSlot).toBeNull();
			expect(announcements[0]?.vendor).toBe("cheftalk_regular");
		});
	});

	describe("rejected", () => {
		it("commits fast-exit noise rejection: audit outcome rejected and inbox completed", async () => {
			const targetWamid = "wamid_noise_test";
			const job = createJob({ id: targetWamid });
			await insertInboxRow(job);

			await repository.recordOutcome({
				kind: "rejected",
				messageId: targetWamid,
				reason: "Noise message rejected",
				audit: {
					classification: "unsupported",
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 250,
					totalCostUsd: 0.00008,
					steps: [
						{
							stepNumber: 1,
							stepName: "classify",
							promptVersionId,
							model: "deepseek-v4",
							startedAt: new Date("2026-11-20T10:00:00.000Z"),
							finishedAt: new Date("2026-11-20T10:00:01.000Z"),
							cachedPromptTokens: 50,
							uncachedPromptTokens: 100,
							outputTokens: 20,
							costUsd: 0.00008,
							finishReason: "stop",
							responseContent: '{"kind":"noise"}',
						},
					],
				},
			});

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0]?.outcome).toBe("rejected");
			expect(audits[0]?.classification).toBe("unsupported");
			expect(audits[0]?.terminalPhase).toBe("classify");
			expect(audits[0]?.errorMessage).toBe("Noise message rejected");

			const steps = await db
				.select()
				.from(messAuditSteps)
				.where(eq(messAuditSteps.auditId, audits[0]!.id));
			expect(steps).toHaveLength(1);

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("completed");
			expect(inbox[0]?.processedAt).not.toBeNull();
		});
	});

	describe("failed", () => {
		it("commits unfixable terminal failure with terminal_phase = verify and inbox failed", async () => {
			const targetWamid = "wamid_fail_unfixable";
			const job = createJob({ id: targetWamid });
			await insertInboxRow(job);

			await repository.recordOutcome({
				kind: "failed",
				messageId: targetWamid,
				terminalPhase: "verify",
				errorReason: "Unfixable hallucination error",
				audit: {
					classification: null,
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 400,
					totalCostUsd: 0,
					steps: [],
				},
			});

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0]?.outcome).toBe("failed");
			expect(audits[0]?.terminalPhase).toBe("verify");
			expect(audits[0]?.errorMessage).toBe("Unfixable hallucination error");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("failed");
			expect(inbox[0]?.processedAt).not.toBeNull();
		});

		it("commits gate invariant terminal failure with terminal_phase = gate and inbox failed", async () => {
			const targetWamid = "wamid_fail_gate";
			const job = createJob({ id: targetWamid });
			await insertInboxRow(job);

			await repository.recordOutcome({
				kind: "failed",
				messageId: targetWamid,
				terminalPhase: "gate",
				errorReason: "Gate validation failed: empty dishes",
				audit: {
					classification: null,
					inputText: job.textBody,
					startedAt: job.sentAt,
					totalDurationMs: 400,
					totalCostUsd: 0,
					steps: [],
				},
			});

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0]?.outcome).toBe("failed");
			expect(audits[0]?.terminalPhase).toBe("gate");
			expect(audits[0]?.errorMessage).toBe("Gate validation failed: empty dishes");

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("failed");
		});
	});

	describe("retry", () => {
		it("updates inbox row status to queued and sets attemptCount without writing audits", async () => {
			const targetWamid = "wamid_retry_test";
			const job = createJob({ id: targetWamid, attemptCount: 2 });
			await insertInboxRow(job);

			await repository.recordOutcome({
				kind: "retry",
				messageId: targetWamid,
				attemptCount: 2,
			});

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("queued");
			expect(inbox[0]?.attemptCount).toBe(2);

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(0);
		});
	});
});
