import { describe, expect, it, vi } from "vitest";
import { MessPipelinePass3Repair } from "../../../src/core/services/MessPipelinePass3Repair";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type { LLMPort, StructuredLLMResponse } from "../../../src/core/ports/LLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";
import type { Pass1MenuExtractionOutput } from "../../../src/core/entities/PipelineContext";

function createJob(overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {}) {
	return new MessInboxJob({
		id: "wamid-test-repair-1",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "media",
		textBody: "Weekly menu attached with updates",
		mediaBuffer: null,
		mediaMimeType: "application/pdf",
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		...overrides,
	});
}

function createMockPromptRegistry(overrides: Partial<PromptRegistryPort> = {}): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockImplementation((subsystem: string, name: string) => {
			return Promise.resolve({
				id: 301,
				promptText: `Prompt for ${subsystem}:${name}`,
				version: 1,
				sha256: `sha-${name}`,
			});
		}),
		registerPrompt: vi.fn().mockResolvedValue({ id: 301, version: 1 }),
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
				cachedPromptTokens: 1400,
				uncachedPromptTokens: 200,
				completionTokens: 75,
				reasoningTokens: 25,
			},
			finishReason: "stop",
			model: "deepseek-flash",
			...response,
		}),
	};
}

describe("MessPipelinePass3Repair", () => {
	describe("Strict Bypass Invariants", () => {
		it("bypasses repair when verificationStatus is no_issues", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "no_issues";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Rice"] }],
			};

			await pass3.execute(ctx);

			expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
			expect(ctx.extractedMenu.slots).toHaveLength(1);
			expect(ctx.accumulator.getSteps()).toHaveLength(0);
		});

		it("bypasses repair when verificationStatus is unfixable", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "unfixable";
			ctx.discrepancies = [
				{
					field: "media",
					issueType: "illegible_source",
					observation: "Photo is too blurry",
				},
			];

			await pass3.execute(ctx);

			expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
			expect(ctx.accumulator.getSteps()).toHaveLength(0);
		});

		it("bypasses repair when verificationStatus is null", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = null;

			await pass3.execute(ctx);

			expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
		});
	});

	describe("Targeted Repair Execution", () => {
		it("replaces ctx.extractedMenu with repaired candidate and records telemetry", async () => {
			const repairedMenu: Pass1MenuExtractionOutput = {
				vendor: "cheftalk_regular",
				slots: [
					{ mealDate: "2026-11-20", mealSlot: "breakfast", items: ["Poha", "Tea"] },
					{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Roti", "Rice"] },
				],
			};

			const llm = createMockLlm({ data: repairedMenu });
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob({
				textBody: "Attached schedule with corrected breakfast",
				sentAt: new Date("2026-11-20T10:00:00Z"),
			});
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";
			ctx.discrepancies = [
				{
					field: "slots[0]",
					issueType: "omission",
					observation: "Breakfast slot omitted from extraction",
					fixSuggestion: "Add breakfast with Poha and Tea",
				},
			];
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Roti", "Rice"] }],
			};

			await pass3.execute(ctx);

			expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "repair");
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:repair",
				expect.stringContaining("Breakfast slot omitted from extraction"),
				expect.anything(),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:repair",
				expect.stringContaining("Attached schedule with corrected breakfast"),
				expect.anything(),
			);

			expect(ctx.extractedMenu).toEqual(repairedMenu);
			expect(ctx.extractedMenu.slots).toHaveLength(2);

			const steps = ctx.accumulator.getSteps();
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatchObject({
				stepNumber: 4,
				stepName: "repair",
				promptVersionId: 301,
				model: "deepseek-flash",
				finishReason: "stop",
				cachedPromptTokens: 1400,
				uncachedPromptTokens: 200,
				reasoningTokens: 25,
				outputTokens: 75,
			});
			expect(steps[0].costUsd).toBeGreaterThan(0);
		});

		it("replaces ctx.extractedAnnouncements with repaired candidate", async () => {
			const repairedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split" as const,
						mealDate: "2026-11-20",
						mealSlot: "lunch" as const,
						vendor: null,
						details: {
							hostelBatches: ["2028"],
							collegeBatches: ["ALL_OTHER_BATCHES"],
							note: null,
						},
					},
				],
			};

			const llm = createMockLlm({ data: repairedAnnouncements });
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob({
				textBody: "Batch 2028 lunch in hostel",
			});
			const ctx = new PipelineContext(job);
			ctx.classification = "announcement";
			ctx.verificationStatus = "repair_required";
			ctx.discrepancies = [
				{
					field: "announcements[0].details.hostelBatches",
					issueType: "transcription_error",
					observation: "Batch 2028 was extracted as 2029",
					fixSuggestion: "Change batch to 2028",
				},
			];
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["2029"],
							collegeBatches: ["ALL_OTHER_BATCHES"],
							note: null,
						},
					},
				],
			};

			await pass3.execute(ctx);

			expect(ctx.extractedAnnouncements).toEqual(repairedAnnouncements);
			expect(ctx.extractedAnnouncements.announcements[0].details).toEqual({
				hostelBatches: ["2028"],
				collegeBatches: ["ALL_OTHER_BATCHES"],
				note: null,
			});
		});

		it("handles raw array of announcements from repair response", async () => {
			const announcementList = [
				{
					announcementType: "dish_update" as const,
					mealDate: "2026-11-20",
					mealSlot: "dinner" as const,
					vendor: null,
					details: {
						dishName: "Paneer Butter Masala",
						action: "added" as const,
					},
				},
			];

			const llm = createMockLlm({ data: announcementList });
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "announcement";
			ctx.verificationStatus = "repair_required";
			ctx.discrepancies = [
				{
					field: "announcements[0].details.action",
					issueType: "semantic_contradiction",
					observation: "Action should be added, not replaced",
				},
			];

			await pass3.execute(ctx);

			expect(ctx.extractedAnnouncements).toEqual({ announcements: announcementList });
		});

		it("forwards rasterizedPages to LLM options", async () => {
			const llm = createMockLlm({
				data: { vendor: "cheftalk_regular", slots: [] },
			});
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";
			const page1 = Buffer.from("page-1-bytes");
			const page2 = Buffer.from("page-2-bytes");
			ctx.rasterizedPages = [page1, page2];

			await pass3.execute(ctx);

			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(String),
				expect.objectContaining({
					images: [page1, page2],
				}),
			);
		});
	});

	describe("Control Flow & Error Handling", () => {
		it("throws when AbortSignal is already aborted", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";

			const controller = new AbortController();
			controller.abort();

			await expect(pass3.execute(ctx, controller.signal)).rejects.toThrow();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
		});

		it("throws when LLM does not support structured response generation", async () => {
			const llm: LLMPort = {
				generateResponse: vi.fn(),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";

			await expect(pass3.execute(ctx)).rejects.toThrow(
				"LLM does not support structured response generation",
			);
		});

		it("parses rawContent JSON when data is missing in LLM response", async () => {
			const repairedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Repaired Rice"] }],
			};
			const llm: LLMPort = {
				generateResponse: vi.fn(),
				generateStructuredResponse: vi.fn().mockResolvedValue({
					rawContent: JSON.stringify(repairedMenu),
					data: undefined,
					usage: { cachedPromptTokens: 100, uncachedPromptTokens: 50, completionTokens: 20 },
					finishReason: "stop",
					model: "deepseek-flash",
				}),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";

			await pass3.execute(ctx);

			expect(ctx.extractedMenu).toEqual(repairedMenu);
		});

		it("throws when LLM returns empty or unparseable response", async () => {
			const llm: LLMPort = {
				generateResponse: vi.fn(),
				generateStructuredResponse: vi.fn().mockResolvedValue({
					rawContent: "",
					data: undefined,
					usage: { cachedPromptTokens: 100, uncachedPromptTokens: 50, completionTokens: 20 },
					finishReason: "stop",
					model: "deepseek-flash",
				}),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.verificationStatus = "repair_required";

			await expect(pass3.execute(ctx)).rejects.toThrow("Failed to parse repair response");
		});

		it("re-applies date typo, non-veg vendor, and batch token normalizations after repair", async () => {
			const promptRegistry = createMockPromptRegistry();
			const job = createJob({ sentAt: new Date("2026-11-20T10:00:00Z") });

			const repairedMenuLlm = createMockLlm({
				data: {
					vendor: "cheftalk_jain",
					slots: [{ mealDate: "2029-11-20", mealSlot: "dinner", items: ["Chicken Curry", "Rice"] }],
				},
			});
			const menuCtx = new PipelineContext(job);
			menuCtx.classification = "menu";
			menuCtx.verificationStatus = "repair_required";
			await new MessPipelinePass3Repair(repairedMenuLlm, promptRegistry).execute(menuCtx);

			expect(menuCtx.extractedMenu?.vendor).toBe("cheftalk_regular");
			expect(menuCtx.extractedMenu?.slots[0]?.mealDate).toBe("2026-11-20");

			const repairedAnnLlm = createMockLlm({
				data: {
					announcements: [
						{
							announcementType: "location_split",
							mealDate: "2029-11-21",
							mealSlot: "lunch",
							vendor: null,
							details: {
								hostelBatches: ["2024 batch"],
								collegeBatches: ["ALL_OTHER_BATCHES"],
								note: null,
							},
						},
					],
				},
			});
			const annCtx = new PipelineContext(job);
			annCtx.classification = "announcement";
			annCtx.verificationStatus = "repair_required";
			await new MessPipelinePass3Repair(repairedAnnLlm, promptRegistry).execute(annCtx);

			const repairedAnn = annCtx.extractedAnnouncements?.announcements[0];
			expect(repairedAnn?.mealDate).toBe("2026-11-21");
			expect((repairedAnn?.details as { hostelBatches: string[] }).hostelBatches).toEqual(["2028"]);
		});
	});
});
