import { describe, expect, it } from "vitest";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { MessMealEntity } from "../../../src/core/entities/MessMealEntity";
import {
	MessAnnouncementEntity,
	LocationSplitPayloadSchema,
	TimingAdjustmentPayloadSchema,
	DishUpdatePayloadSchema,
	MealSwapPayloadSchema,
	normalizeBatchToken,
} from "../../../src/core/entities/MessAnnouncementEntity";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import { ExecutionAccumulator } from "../../../src/core/services/ExecutionAccumulator";

function createSampleJob(overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {}) {
	return new MessInboxJob({
		id: 1,
		messageId: "wamid-test-123",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "text",
		textBody: "Today lunch in hostel for all batches",
		mediaBuffer: null,
		mediaMimeType: null,
		mediaFilename: null,
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		errorMessage: null,
		...overrides,
	});
}

describe("PipelineContext", () => {
	it("initializes with default values and retains job reference", () => {
		const job = createSampleJob();
		const ctx = new PipelineContext(job);

		expect(ctx.job).toBe(job);
		expect(ctx.classification).toBeNull();
		expect(ctx.rasterizedPages).toEqual([]);
		expect(ctx.extractedMenu).toBeNull();
		expect(ctx.extractedAnnouncements).toBeNull();
		expect(ctx.verificationStatus).toBeNull();
		expect(ctx.verificationSummary).toBe("");
		expect(ctx.discrepancies).toEqual([]);
		expect(ctx.accumulator).toBeInstanceOf(ExecutionAccumulator);
	});

	it("evaluates isNoise() correctly based on classification", () => {
		const ctx = new PipelineContext(createSampleJob());

		expect(ctx.isNoise()).toBe(false);

		ctx.classification = "menu";
		expect(ctx.isNoise()).toBe(false);

		ctx.classification = "announcement";
		expect(ctx.isNoise()).toBe(false);

		ctx.classification = "unsupported";
		expect(ctx.isNoise()).toBe(true);
	});

	it("evaluates requiresRepair() correctly based on verification status", () => {
		const ctx = new PipelineContext(createSampleJob());

		expect(ctx.requiresRepair()).toBe(false);

		ctx.verificationStatus = "no_issues";
		expect(ctx.requiresRepair()).toBe(false);

		ctx.verificationStatus = "unfixable";
		expect(ctx.requiresRepair()).toBe(false);

		ctx.verificationStatus = "repair_required";
		expect(ctx.requiresRepair()).toBe(true);
	});

	it("evaluates isUnfixable() correctly based on verification status", () => {
		const ctx = new PipelineContext(createSampleJob());

		expect(ctx.isUnfixable()).toBe(false);

		ctx.verificationStatus = "no_issues";
		expect(ctx.isUnfixable()).toBe(false);

		ctx.verificationStatus = "repair_required";
		expect(ctx.isUnfixable()).toBe(false);

		ctx.verificationStatus = "unfixable";
		expect(ctx.isUnfixable()).toBe(true);
	});
});

describe("MessInboxJob", () => {
	it("creates a text message job with expected properties", () => {
		const job = createSampleJob();

		expect(job.id).toBe(1);
		expect(job.messageId).toBe("wamid-test-123");
		expect(job.senderJid).toBe("919876543210@s.whatsapp.net");
		expect(job.messageType).toBe("text");
		expect(job.textBody).toBe("Today lunch in hostel for all batches");
		expect(job.mediaBuffer).toBeNull();
		expect(job.mediaMimeType).toBeNull();
		expect(job.attemptCount).toBe(1);
		expect(job.status).toBe("processing");
		expect(job.errorMessage).toBeNull();
	});

	it("creates a media message job with buffer and mime type", () => {
		const buffer = Buffer.from("%PDF-1.4 sample", "utf-8");
		const job = new MessInboxJob({
			id: 2,
			messageId: "wamid-media-456",
			senderJid: "919876543211@s.whatsapp.net",
			messageType: "media",
			textBody: "Weekly menu schedule",
			mediaBuffer: buffer,
			mediaMimeType: "application/pdf",
			mediaFilename: "menu.pdf",
			sentAt: new Date("2026-11-20T11:00:00Z"),
			attemptCount: 0,
			status: "queued",
		});

		expect(job.mediaBuffer).toBe(buffer);
		expect(job.mediaMimeType).toBe("application/pdf");
		expect(job.mediaFilename).toBe("menu.pdf");
		expect(job.status).toBe("queued");
	});
});

describe("MessMealEntity", () => {
	it("creates an active meal slot entity with valid dishes", () => {
		const meal = new MessMealEntity({
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Paneer Butter Masala", "Dal Tadka", "Roti", "Rice"],
			sourceMessageId: "wamid-test-123",
		});

		expect(meal.mealDate).toBe("2026-11-20");
		expect(meal.mealSlot).toBe("lunch");
		expect(meal.vendor).toBe("cheftalk_regular");
		expect(meal.items).toEqual(["Paneer Butter Masala", "Dal Tadka", "Roti", "Rice"]);
		expect(meal.sourceMessageId).toBe("wamid-test-123");
		expect(meal.status).toBe("active");
		expect(meal.supersededBy).toBeNull();
	});

	it("throws an error when items array is empty", () => {
		expect(
			() =>
				new MessMealEntity({
					mealDate: "2026-11-20",
					mealSlot: "dinner",
					vendor: "tcb",
					items: [],
					sourceMessageId: "wamid-test-123",
				}),
		).toThrow("A meal must contain at least one dish item");
	});

	it("accepts superseded status with supersededBy identifier", () => {
		const meal = new MessMealEntity({
			mealDate: "2026-11-20",
			mealSlot: "dinner",
			vendor: "cheftalk_jain",
			items: ["Khichdi", "Kadhi"],
			sourceMessageId: "wamid-old-111",
			status: "superseded",
			supersededBy: "wamid-new-222",
		});

		expect(meal.status).toBe("superseded");
		expect(meal.supersededBy).toBe("wamid-new-222");
	});
});

describe("MessAnnouncementEntity & Payload Schemas", () => {
	it("normalizes batch tokens correctly", () => {
		expect(normalizeBatchToken("Batch 2023")).toBe("2027");
		expect(normalizeBatchToken("group 2024 B")).toBe("2028 B");
		expect(normalizeBatchToken("2025")).toBe("2029");
		expect(normalizeBatchToken("2026 C")).toBe("2030 C");
		expect(normalizeBatchToken("ALL_BATCHES")).toBe("ALL_BATCHES");
	});

	it("validates LocationSplitPayloadSchema", () => {
		const validPayload = {
			hostelBatches: ["2027", "2028 A"],
			collegeBatches: ["2029", "2030"],
			note: "Due to auditorium event",
		};
		const parsed = LocationSplitPayloadSchema.parse(validPayload);
		expect(parsed.hostelBatches).toEqual(["2027", "2028 A"]);

		expect(() =>
			LocationSplitPayloadSchema.parse({
				hostelBatches: [],
				collegeBatches: [],
			}),
		).toThrow();

		expect(() =>
			LocationSplitPayloadSchema.parse({
				hostelBatches: ["ALL_BATCHES"],
				collegeBatches: ["ALL_BATCHES"],
			}),
		).toThrow();
	});

	it("validates TimingAdjustmentPayloadSchema", () => {
		const validPayload = {
			opensAt: "12:30",
			closesAt: "15:00",
			reason: "Rain delay",
		};
		const parsed = TimingAdjustmentPayloadSchema.parse(validPayload);
		expect(parsed.opensAt).toBe("12:30");
		expect(parsed.closesAt).toBe("15:00");

		expect(() =>
			TimingAdjustmentPayloadSchema.parse({
				opensAt: "15:00",
				closesAt: "12:30",
			}),
		).toThrow();

		expect(() =>
			TimingAdjustmentPayloadSchema.parse({
				opensAt: null,
				closesAt: null,
			}),
		).toThrow();
	});

	it("validates DishUpdatePayloadSchema discriminated union", () => {
		const replacement = DishUpdatePayloadSchema.parse({
			changeType: "replacement",
			originalItem: "Aloo Gobi",
			newItem: "Bhindi Masala",
		});
		expect(replacement.changeType).toBe("replacement");

		const addition = DishUpdatePayloadSchema.parse({
			changeType: "addition",
			addedItem: "Ice Cream",
		});
		expect(addition.changeType).toBe("addition");

		const cancellation = DishUpdatePayloadSchema.parse({
			changeType: "cancellation",
			cancelledItem: "Gulab Jamun",
		});
		expect(cancellation.changeType).toBe("cancellation");

		const fullReplacement = DishUpdatePayloadSchema.parse({
			changeType: "full_replacement",
			items: ["Pav Bhaji", "Pulao"],
		});
		expect(fullReplacement.changeType).toBe("full_replacement");

		expect(() =>
			DishUpdatePayloadSchema.parse({
				changeType: "replacement",
				originalItem: "Paneer",
				newItem: "paneer",
			}),
		).toThrow();
	});

	it("validates MealSwapPayloadSchema", () => {
		const validSwap = {
			peerDate: "2026-11-21",
			peerSlot: "dinner" as const,
			reason: "Festival special",
		};
		const parsed = MealSwapPayloadSchema.parse(validSwap);
		expect(parsed.peerDate).toBe("2026-11-21");
		expect(parsed.peerSlot).toBe("dinner");

		expect(() =>
			MealSwapPayloadSchema.parse({
				peerDate: "21-11-2026",
				peerSlot: "dinner",
			}),
		).toThrow();
	});

	it("instantiates MessAnnouncementEntity correctly", () => {
		const announcement = new MessAnnouncementEntity({
			announcementType: "timing_adjustment",
			mealDate: "2026-11-20",
			mealSlot: "lunch",
			vendor: null,
			details: {
				opensAt: "12:30",
				closesAt: "15:00",
				reason: "Extended for symposium",
			},
			sourceMessageId: "wamid-test-123",
			isActive: true,
		});

		expect(announcement.announcementType).toBe("timing_adjustment");
		expect(announcement.mealDate).toBe("2026-11-20");
		expect(announcement.mealSlot).toBe("lunch");
		expect(announcement.vendor).toBeNull();
		expect(announcement.sourceMessageId).toBe("wamid-test-123");
		expect(announcement.isActive).toBe(true);
	});
});

describe("ExecutionAccumulator", () => {
	it("records steps and calculates totals correctly", () => {
		const accumulator = new ExecutionAccumulator();
		expect(accumulator.getSteps()).toHaveLength(0);
		expect(accumulator.getTotalCostUsd()).toBe(0);

		accumulator.recordStep({
			stepNumber: 1,
			stepName: "classify",
			promptVersionId: 10,
			model: "deepseek-chat",
			startedAt: new Date("2026-11-20T10:00:00Z"),
			finishedAt: new Date("2026-11-20T10:00:01Z"),
			cachedPromptTokens: 100,
			uncachedPromptTokens: 200,
			reasoningTokens: 0,
			outputTokens: 50,
			costUsd: 0.00025,
			finishReason: "stop",
			responseContent: "menu",
		});

		accumulator.recordStep({
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: 11,
			model: "deepseek-chat",
			startedAt: new Date("2026-11-20T10:00:01Z"),
			finishedAt: new Date("2026-11-20T10:00:03Z"),
			cachedPromptTokens: 500,
			uncachedPromptTokens: 300,
			reasoningTokens: 100,
			outputTokens: 250,
			costUsd: 0.0012,
			finishReason: "stop",
			responseContent: "{}",
		});

		expect(accumulator.getSteps()).toHaveLength(2);
		expect(accumulator.getTotalCostUsd()).toBeCloseTo(0.00145);

		const tokens = accumulator.getAggregateTokens();
		expect(tokens.cached).toBe(600);
		expect(tokens.uncached).toBe(500);
		expect(tokens.reasoning).toBe(100);
		expect(tokens.output).toBe(300);
		expect(tokens.total).toBe(1500);
		expect(accumulator.getTotalDurationMs()).toBeGreaterThanOrEqual(0);
	});
});
