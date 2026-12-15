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
import type { MessIngestionOutcome } from "../../../../../src/core/ports/MessIngestionRepositoryPort";
import { createPostgresTestDb } from "../../../../helpers/postgresTestDb";

describe("PostgresMessIngestionRepository", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const repository = new PostgresMessIngestionRepository(db);
	const defaultSentAt = new Date("2026-11-20T10:00:00.000Z");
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

	async function seedInboxRow(
		id: string,
		options: {
			status?: "queued" | "processing" | "completed" | "failed";
			attemptCount?: number;
			textBody?: string;
		} = {},
	): Promise<void> {
		await db.insert(messInbox).values({
			id,
			sender: "admin@s.whatsapp.net",
			sentAt: defaultSentAt,
			status: options.status ?? "processing",
			attemptCount: options.attemptCount ?? 1,
			messageType: "text",
			textBody: options.textBody ?? "Menu update",
		});
	}

	describe("accepted_menu & accepted_announcements", () => {
		it("atomically commits menu: pre-purges old rows, batch-supersedes matching slots only, inserts active slots, audits, and completes inbox", async () => {
			const targetWamid = "wamid_menu_test";
			await seedInboxRow(targetWamid);

			const baselineWamid = "wamid_baseline";
			await seedInboxRow(baselineWamid, { status: "completed" });
			await db.insert(messMeals).values([
				{
					messageId: baselineWamid,
					mealDate: "2026-11-21",
					mealSlot: "lunch",
					vendor: "cheftalk_regular",
					items: ["Old Dal", "Old Rice"],
					status: "active",
				},
				{
					messageId: baselineWamid,
					mealDate: "2026-11-21",
					mealSlot: "dinner",
					vendor: "cheftalk_regular",
					items: ["Old Curry", "Old Roti"],
					status: "active",
				},
				{
					messageId: baselineWamid,
					mealDate: "2026-11-22",
					mealSlot: "breakfast",
					vendor: "cheftalk_regular",
					items: ["Unrelated Poha"],
					status: "active",
				},
			]);

			// Pre-existing row for targetWamid simulates re-processing cleanup.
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
					inputText: "Menu update",
					startedAt: defaultSentAt,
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

			const staleRows = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.mealDate, "2026-11-20"));
			expect(staleRows).toHaveLength(0);

			const baselineRows = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.messageId, baselineWamid));
			const superseded = baselineRows.filter((row) => row.status === "superseded");
			const untouched = baselineRows.filter((row) => row.status === "active");
			expect(superseded).toHaveLength(2);
			expect(superseded.every((row) => row.supersededBy === targetWamid && row.supersededAt)).toBe(
				true,
			);
			expect(untouched).toHaveLength(1);
			expect(untouched[0]?.mealDate).toBe("2026-11-22");

			const newSlots = await db
				.select()
				.from(messMeals)
				.where(eq(messMeals.messageId, targetWamid));
			expect(newSlots).toHaveLength(2);
			expect(newSlots.every((s) => s.status === "active")).toBe(true);

			const audits = await db
				.select()
				.from(messAudits)
				.where(eq(messAudits.messageId, targetWamid));
			expect(audits).toHaveLength(1);
			expect(audits[0]?.outcome).toBe("accepted");
			expect(audits[0]?.classification).toBe("menu");
			expect(audits[0]?.terminalPhase).toBe("gate");
			expect(Number(audits[0]?.totalCostUsd)).toBeCloseTo(0.00015, 5);

			const steps = await db
				.select()
				.from(messAuditSteps)
				.where(eq(messAuditSteps.auditId, audits[0]!.id));
			expect(steps).toHaveLength(1);
			expect(steps[0]?.stepName).toBe("classify");
			expect(steps[0]?.model).toBe("deepseek-v4");
			expect(steps[0]?.durationMs).toBe(1000);
			expect(steps[0]?.totalTokens).toBe(400);

			const inboxRows = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inboxRows[0]?.status).toBe("completed");
			expect(inboxRows[0]?.processedAt?.getTime()).toBe(audits[0]?.processedAt.getTime());
		});

		it("atomically commits operational announcements including reciprocal swap rows and null slots", async () => {
			const targetWamid = "wamid_ann_test";
			await seedInboxRow(targetWamid);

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
					inputText: "Menu update",
					startedAt: defaultSentAt,
					totalDurationMs: 500,
					totalCostUsd: 0,
					steps: [],
				},
			});

			const announcements = await db
				.select()
				.from(messAnnouncements)
				.where(eq(messAnnouncements.messageId, targetWamid));
			expect(announcements).toHaveLength(3);
			expect(
				announcements.map((a) => [a.announcementType, a.mealDate, a.mealSlot, a.vendor]),
			).toEqual([
				["meal_swap", "2026-11-22", "dinner", null],
				["meal_swap", "2026-11-23", "dinner", null],
				["dish_update", "2026-11-20", null, "cheftalk_regular"],
			]);

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("completed");
		});
	});

	describe("rejected", () => {
		it("commits fast-exit noise rejection with default step fallbacks and inbox completed", async () => {
			const targetWamid = "wamid_noise_test";
			await seedInboxRow(targetWamid);

			await repository.recordOutcome({
				kind: "rejected",
				messageId: targetWamid,
				reason: "Noise message rejected",
				audit: {
					classification: "unsupported",
					inputText: "Menu update",
					startedAt: defaultSentAt,
					totalDurationMs: 250,
					totalCostUsd: 0,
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
			expect(steps[0]?.costUsd).toBe("0.00000000");
			expect(steps[0]?.reasoningTokens).toBe(0);
			expect(steps[0]?.reasoningContent).toBeNull();

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("completed");
			expect(inbox[0]?.processedAt).not.toBeNull();
		});
	});

	describe("failed", () => {
		it.each([
			{
				targetWamid: "wamid_fail_unfixable",
				terminalPhase: "verify" as const,
				errorReason: "Unfixable hallucination error",
			},
			{
				targetWamid: "wamid_fail_gate",
				terminalPhase: "gate" as const,
				errorReason: "Gate validation failed: empty dishes",
			},
		])(
			"commits terminal failure ($terminalPhase) and marks inbox failed",
			async ({ targetWamid, terminalPhase, errorReason }) => {
				await seedInboxRow(targetWamid);

				await repository.recordOutcome({
					kind: "failed",
					messageId: targetWamid,
					terminalPhase,
					errorReason,
					audit: {
						classification: null,
						inputText: "Menu update",
						startedAt: defaultSentAt,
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
				expect(audits[0]?.terminalPhase).toBe(terminalPhase);
				expect(audits[0]?.errorMessage).toBe(errorReason);

				const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
				expect(inbox[0]?.status).toBe("failed");
				expect(inbox[0]?.processedAt).not.toBeNull();
			},
		);
	});

	describe("retry", () => {
		it("updates inbox row status to queued and sets attemptCount without writing audits", async () => {
			const targetWamid = "wamid_retry_test";
			await seedInboxRow(targetWamid, { attemptCount: 2 });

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

	describe("processing claim guard & rollback", () => {
		const emptyAudit = {
			classification: null,
			inputText: "Menu update",
			startedAt: defaultSentAt,
			totalDurationMs: 100,
			totalCostUsd: 0,
			steps: [],
		};

		it("rolls back meals and audits when mess_inbox row is not in processing state", async () => {
			const targetWamid = "wamid_already_completed";
			await seedInboxRow(targetWamid, { status: "completed" });

			await expect(
				repository.recordOutcome({
					kind: "accepted_menu",
					messageId: targetWamid,
					meals: [
						{
							mealDate: "2026-11-21",
							mealSlot: "lunch",
							vendor: "cheftalk_regular",
							items: ["Dal", "Rice"],
						},
					],
					audit: { ...emptyAudit, classification: "menu" },
				}),
			).rejects.toThrow(/processing/i);

			expect(
				await db.select().from(messMeals).where(eq(messMeals.messageId, targetWamid)),
			).toHaveLength(0);
			expect(
				await db.select().from(messAudits).where(eq(messAudits.messageId, targetWamid)),
			).toHaveLength(0);
		});

		it("rolls back inbox status and meals when a subsequent step insert fails inside the transaction", async () => {
			const targetWamid = "wamid_tx_rollback";
			await seedInboxRow(targetWamid);

			await expect(
				repository.recordOutcome({
					kind: "accepted_menu",
					messageId: targetWamid,
					meals: [
						{
							mealDate: "2026-11-21",
							mealSlot: "lunch",
							vendor: "cheftalk_regular",
							items: ["Dal", "Rice"],
						},
					],
					audit: {
						...emptyAudit,
						classification: "menu",
						steps: [
							{
								stepNumber: 1,
								stepName: "classify",
								promptVersionId: 999_999,
								model: "deepseek-v4",
								startedAt: defaultSentAt,
								finishedAt: defaultSentAt,
								cachedPromptTokens: 0,
								uncachedPromptTokens: 10,
								outputTokens: 5,
								finishReason: "stop",
								responseContent: "{}",
							},
						],
					},
				}),
			).rejects.toThrow();

			const inbox = await db.select().from(messInbox).where(eq(messInbox.id, targetWamid));
			expect(inbox[0]?.status).toBe("processing");
			expect(inbox[0]?.processedAt).toBeNull();
			expect(
				await db.select().from(messMeals).where(eq(messMeals.messageId, targetWamid)),
			).toHaveLength(0);
			expect(
				await db.select().from(messAudits).where(eq(messAudits.messageId, targetWamid)),
			).toHaveLength(0);
		});

		it.each<MessIngestionOutcome>([
			{
				kind: "accepted_announcements",
				messageId: "wamid_missing",
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						vendor: "tcb",
						details: { changeType: "addition", addedItem: "Sweet" },
					},
				],
				audit: { ...emptyAudit, classification: "announcement" },
			},
			{
				kind: "rejected",
				messageId: "wamid_missing",
				reason: "Noise",
				audit: { ...emptyAudit, classification: "unsupported" },
			},
			{
				kind: "failed",
				messageId: "wamid_missing",
				terminalPhase: "verify",
				errorReason: "Defect",
				audit: emptyAudit,
			},
			{
				kind: "retry",
				messageId: "wamid_missing",
				attemptCount: 1,
			},
		])("rejects $kind outcome when mess_inbox row is missing or unclaimed", async (outcome) => {
			await expect(repository.recordOutcome(outcome)).rejects.toThrow(/processing/i);
			expect(
				await db
					.select()
					.from(messAnnouncements)
					.where(eq(messAnnouncements.messageId, "wamid_missing")),
			).toHaveLength(0);
			expect(
				await db.select().from(messAudits).where(eq(messAudits.messageId, "wamid_missing")),
			).toHaveLength(0);
		});
	});
});
