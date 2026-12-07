import { describe, expect, it, vi } from "vitest";
import { MessPipelinePass1Extract } from "../../../src/core/services/MessPipelinePass1Extract";
import type {
	MediaMessInboxJob,
	MessInboxJob,
	TextMessInboxJob,
} from "../../../src/core/entities/MessInboxJob";
import { createPipelineContext } from "../../../src/core/services/PipelineContext";
import type { LLMPort, StructuredLLMResponse } from "../../../src/core/ports/LLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";

function createJob(
	overrides: Partial<TextMessInboxJob> | Partial<MediaMessInboxJob> = {},
): MessInboxJob {
	const base = {
		id: overrides.id ?? "wamid-test-123",
		textBody:
			overrides.textBody !== undefined
				? overrides.textBody
				: "Today lunch in hostel for all batches",
		sentAt: overrides.sentAt ?? new Date("2026-11-20T10:00:00Z"),
		attemptCount: overrides.attemptCount ?? 1,
	};
	if (overrides.messageType === "media") {
		return {
			...base,
			messageType: "media",
			mediaBuffer: overrides.mediaBuffer ?? Buffer.from(""),
			mediaMimeType: overrides.mediaMimeType ?? "application/pdf",
		};
	}
	return { ...base, messageType: "text" };
}

function createMockPromptRegistry(overrides: Partial<PromptRegistryPort> = {}): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockImplementation((subsystem: string, name: string) => {
			return Promise.resolve({
				id: name === "extract_menu" ? 101 : 102,
				promptText: `Prompt for ${subsystem}:${name}`,
				version: 1,
				sha256: `sha-${name}`,
			});
		}),
		registerPrompt: vi.fn().mockResolvedValue({ id: 101, version: 1 }),
		...overrides,
	};
}

function createMockLlm(response: Partial<StructuredLLMResponse<unknown>> = {}): LLMPort {
	return {
		generateResponse: vi.fn(),
		generateStructuredResponse: vi.fn().mockResolvedValue({
			rawContent: JSON.stringify(response.data ?? {}),
			data: response.data ?? {},
			usage: {
				cachedPromptTokens: 1200,
				uncachedPromptTokens: 300,
				completionTokens: 80,
				reasoningTokens: 20,
			},
			finishReason: "stop",
			model: "deepseek-flash",
			...response,
		}),
	};
}

describe("MessPipelinePass1Extract", () => {
	describe("Route A: Menu Extraction", () => {
		it("extracts slots with extract_menu prompt and records telemetry", async () => {
			const menuData = {
				vendor: "cheftalk_regular",
				weekStartDate: "2026-11-16",
				weekEndDate: "2026-11-22",
				slots: [
					{
						mealDate: "2026-11-16",
						mealSlot: "breakfast",
						items: ["Poha", "Tea"],
					},
					{
						mealDate: "2026-11-16",
						mealSlot: "lunch",
						items: ["Dal", "Roti", "Rice"],
					},
				],
			};

			const llm = createMockLlm({
				data: menuData,
				reasoning: "Extracted 2 slots from breakfast and lunch",
			});
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob({
				messageType: "media",
				textBody: "Please find attached schedule",
			});
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";
			ctx.rasterizedPages = [Buffer.from("fake-png-page-1")];
			ctx.extractedPdfText = "LOBIYA MASALA\nDAL METHI";

			await pass1.execute(ctx);

			expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "extract_menu");
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:extract_menu",
				expect.stringContaining("Sent At: 2026-11-20T10:00:00.000Z"),
				expect.objectContaining({
					images: ctx.rasterizedPages,
				}),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:extract_menu",
				expect.stringContaining("PDF Embedded Text (Page 1, spelling reference only"),
				expect.any(Object),
			);
			expect(ctx.accumulator.getSteps()[0]?.reasoningContent).toBe(
				"Extracted 2 slots from breakfast and lunch",
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:extract_menu",
				expect.stringContaining("Text Body: Please find attached schedule"),
				expect.anything(),
			);

			expect(ctx.extractedMenu).toBeDefined();
			expect(ctx.extractedMenu?.vendor).toBe("cheftalk_regular");
			expect(ctx.extractedMenu?.slots).toHaveLength(2);

			const steps = ctx.accumulator.getSteps();
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatchObject({
				stepNumber: 2,
				stepName: "extract",
				promptVersionId: 101,
				model: "deepseek-flash",
				finishReason: "stop",
				cachedPromptTokens: 1200,
				uncachedPromptTokens: 300,
				reasoningTokens: 20,
				outputTokens: 80,
			});
			expect(steps[0].costUsd).toBeGreaterThan(0);
		});

		it("normalizes admin date typos in slots and week dates (2029-XX-YY -> 2026-XX-YY)", async () => {
			const menuWithTypo = {
				vendor: "cheftalk_jain",
				weekStartDate: "2029-11-16",
				weekEndDate: "2029-11-22",
				slots: [
					{
						mealDate: "2029-11-16",
						mealSlot: "lunch",
						items: ["Paneer Bhurji", "Roti"],
					},
					{
						mealDate: "2029-11-17",
						mealSlot: "dinner",
						items: ["Khichdi", "Kadhi"],
					},
				],
			};

			const llm = createMockLlm({ data: menuWithTypo });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob({ sentAt: new Date("2026-11-16T08:00:00Z") });
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			await pass1.execute(ctx);

			expect(ctx.extractedMenu?.weekStartDate).toBe("2026-11-16");
			expect(ctx.extractedMenu?.weekEndDate).toBe("2026-11-22");
			expect(ctx.extractedMenu?.slots[0].mealDate).toBe("2026-11-16");
			expect(ctx.extractedMenu?.slots[1].mealDate).toBe("2026-11-17");
			expect(ctx.extractedMenu?.vendor).toBe("cheftalk_jain");
		});

		it("does not alter legitimate dates on the 29th day of a month (e.g. 2026-10-29)", async () => {
			const menuWith29th = {
				vendor: "cheftalk_regular",
				weekStartDate: "2026-10-26",
				weekEndDate: "2026-11-01",
				slots: [
					{
						mealDate: "2026-10-29",
						mealSlot: "dinner",
						items: ["Dal Makhani", "Naan"],
					},
				],
			};

			const llm = createMockLlm({ data: menuWith29th });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob({ sentAt: new Date("2026-10-26T08:00:00Z") });
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			await pass1.execute(ctx);

			expect(ctx.extractedMenu?.slots[0].mealDate).toBe("2026-10-29");
		});

		it("applies non-veg dish heuristic forcing vendor to cheftalk_regular", async () => {
			const menuWithNonVeg = {
				vendor: "cheftalk_jain", // Mistakenly identified as Jain by LLM
				slots: [
					{
						mealDate: "2026-11-16",
						mealSlot: "breakfast",
						items: ["Boiled Egg", "Bread", "Butter"],
					},
					{
						mealDate: "2026-11-16",
						mealSlot: "dinner",
						items: ["Chicken Biryani", "Raita"],
					},
				],
			};

			const llm = createMockLlm({ data: menuWithNonVeg });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob();
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			await pass1.execute(ctx);

			expect(ctx.extractedMenu?.vendor).toBe("cheftalk_regular");
		});

		it("preserves veg-only vendor when no non-veg dishes are present", async () => {
			const menuVeg = {
				vendor: "cheftalk_jain",
				slots: [
					{
						mealDate: "2026-11-16",
						mealSlot: "lunch",
						items: ["Eggplant Curry", "Dal Tadka", "Jeera Rice"],
					},
				],
			};

			const llm = createMockLlm({ data: menuVeg });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob();
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			await pass1.execute(ctx);

			expect(ctx.extractedMenu?.vendor).toBe("cheftalk_jain");
		});

		it("preserves tcb vendor even when non-veg dishes are present", async () => {
			const tcbMenuWithNonVeg = {
				vendor: "tcb",
				slots: [
					{
						mealDate: "2026-11-30",
						mealSlot: "breakfast",
						items: ["Poha", "Boiled Eggs", "Tea / Coffee"],
					},
					{
						mealDate: "2026-12-02",
						mealSlot: "dinner",
						items: ["Chicken Curry", "Steam Rice"],
					},
				],
			};

			const llm = createMockLlm({ data: tcbMenuWithNonVeg });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const ctx = createPipelineContext(createJob());
			ctx.classification = "menu";

			await pass1.execute(ctx);

			expect(ctx.extractedMenu?.vendor).toBe("tcb");
		});
	});

	describe("Route B: Announcement Extraction", () => {
		it("extracts compound announcements array with batch expansion and date typo normalization", async () => {
			const compoundAnnouncementData = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2029-10-18",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["2024 batch", "2025 A,C"],
							collegeBatches: ["2025 group", "ALL_OTHER_BATCHES"],
							note: "Seating split due to event",
						},
					},
					{
						announcementType: "timing_adjustment",
						mealDate: "2029-10-18",
						mealSlot: "lunch",
						vendor: null,
						details: {
							opensAt: "12:00",
							closesAt: "15:00",
							reason: "Extended timing",
						},
					},
				],
			};

			const llm = createMockLlm({ data: compoundAnnouncementData });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob({
				textBody: "Oct 18: Lunch in hostel for 2024 and 2025 A,C. Lunch extended till 3 PM.",
				sentAt: new Date("2026-10-17T12:00:00Z"),
			});
			const ctx = createPipelineContext(job);
			ctx.classification = "announcement";

			await pass1.execute(ctx);

			expect(promptRegistry.getPrompt).toHaveBeenCalledWith(
				"mess_ingestion",
				"extract_announcement",
			);
			expect(ctx.extractedAnnouncements?.announcements).toHaveLength(2);

			const split = ctx.extractedAnnouncements?.announcements[0];
			expect(split?.announcementType).toBe("location_split");
			expect(split?.mealDate).toBe("2026-10-18");
			expect((split?.details as any).hostelBatches).toEqual(["2028", "2029 A", "2029 C"]);
			expect((split?.details as any).collegeBatches).toEqual(["2029", "ALL_OTHER_BATCHES"]);

			const timing = ctx.extractedAnnouncements?.announcements[1];
			expect(timing?.announcementType).toBe("timing_adjustment");
			expect(timing?.mealDate).toBe("2026-10-18");
			expect((timing?.details as any).closesAt).toBe("15:00");
		});

		it("normalizes single announcement and meal swap date typo", async () => {
			const swapData = {
				announcementType: "meal_swap",
				mealDate: "2029-11-20",
				mealSlot: "dinner",
				vendor: "cheftalk_regular",
				details: {
					swappedWithDate: "2029-11-21",
					swappedWithSlot: "dinner",
					reason: "Admin swap",
				},
			};

			const llm = createMockLlm({ data: swapData });
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob({ sentAt: new Date("2026-11-20T09:00:00Z") });
			const ctx = createPipelineContext(job);
			ctx.classification = "announcement";

			await pass1.execute(ctx);

			expect(ctx.extractedAnnouncements?.announcements).toHaveLength(1);
			const swap = ctx.extractedAnnouncements?.announcements[0];
			expect(swap?.mealDate).toBe("2026-11-20");
			expect((swap?.details as any).swappedWithDate).toBe("2026-11-21");
		});
	});

	describe("Control Flow & Telemetry", () => {
		it("does nothing if classification is not menu or announcement", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob();
			const ctx = createPipelineContext(job);
			ctx.classification = "unsupported";

			await pass1.execute(ctx);

			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
			expect(ctx.extractedMenu).toBeNull();
			expect(ctx.extractedAnnouncements).toBeNull();
			expect(ctx.accumulator.getSteps()).toHaveLength(0);
		});

		it("throws when AbortSignal is already aborted", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob();
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			const controller = new AbortController();
			controller.abort();

			await expect(pass1.execute(ctx, controller.signal)).rejects.toThrow();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
		});

		it("throws when LLM does not support structured response", async () => {
			const llm: LLMPort = {
				generateResponse: vi.fn(),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

			const job = createJob();
			const ctx = createPipelineContext(job);
			ctx.classification = "menu";

			await expect(pass1.execute(ctx)).rejects.toThrow(
				"LLM does not support structured response generation",
			);
		});
	});
});
