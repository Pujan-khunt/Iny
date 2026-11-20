import { describe, expect, it, vi } from "vitest";
import { MessPipelinePass2Verify } from "../../../src/core/services/MessPipelinePass2Verify";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type { LLMPort, StructuredLLMResponse } from "../../../src/core/ports/LLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";
import type { Pass2VerificationOutput } from "../../../src/core/services/MessPipelinePass2Verify";

function createJob(overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {}) {
	return new MessInboxJob({
		id: 1,
		messageId: "wamid-test-verify-1",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "media",
		textBody: "Weekly menu attached",
		mediaBuffer: null,
		mediaMimeType: "application/pdf",
		mediaFilename: "MessMenu.pdf",
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		errorMessage: null,
		...overrides,
	});
}

function createMockPromptRegistry(overrides: Partial<PromptRegistryPort> = {}): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockImplementation((subsystem: string, name: string) => {
			return Promise.resolve({
				id: 201,
				promptText: `Prompt for ${subsystem}:${name}`,
				version: 1,
				sha256: `sha-${name}`,
			});
		}),
		registerPrompt: vi.fn().mockResolvedValue({ id: 201, version: 1 }),
		...overrides,
	};
}

function createMockLlm(
	response: Partial<StructuredLLMResponse<Pass2VerificationOutput>> = {},
): LLMPort {
	return {
		generateResponse: vi.fn(),
		generateStructuredResponse: vi.fn().mockResolvedValue({
			rawContent: JSON.stringify(response.data ?? {}),
			data: response.data ?? {
				status: "no_issues",
				summary: "Extraction perfectly matches source",
				discrepancies: [],
			},
			usage: {
				cachedPromptTokens: 1500,
				uncachedPromptTokens: 250,
				completionTokens: 60,
				reasoningTokens: 15,
			},
			finishReason: "stop",
			model: "deepseek-flash",
			...response,
		}),
	};
}

describe("MessPipelinePass2Verify", () => {
	describe("3-State Verification Verdicts", () => {
		it("handles no_issues verdict and records telemetry into accumulator", async () => {
			const verifyOutput: Pass2VerificationOutput = {
				status: "no_issues",
				summary: "Menu extraction perfectly matches source",
				discrepancies: [],
			};
			const llm = createMockLlm({ data: verifyOutput });
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Rice", "Dal"] }],
			};

			await pass2.execute(ctx);

			expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "verify");
			expect(ctx.verificationStatus).toBe("no_issues");
			expect(ctx.verificationSummary).toBe("Menu extraction perfectly matches source");
			expect(ctx.discrepancies).toEqual([]);
			expect(ctx.requiresRepair()).toBe(false);
			expect(ctx.isUnfixable()).toBe(false);

			const steps = ctx.accumulator.getSteps();
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatchObject({
				stepNumber: 3,
				stepName: "verify",
				promptVersionId: 201,
				model: "deepseek-flash",
				finishReason: "stop",
				cachedPromptTokens: 1500,
				uncachedPromptTokens: 250,
				reasoningTokens: 15,
				outputTokens: 60,
			});
			expect(steps[0].costUsd).toBeGreaterThan(0);
		});

		it("handles repair_required verdict with discrepancies", async () => {
			const verifyOutput: Pass2VerificationOutput = {
				status: "repair_required",
				summary: "Missed dinner slot and misspelled dish",
				discrepancies: [
					{
						field: "slots[1]",
						issueType: "omission",
						observation: "Dinner slot omitted from extraction",
						fixSuggestion: "Add dinner slot with Dal and Roti",
					},
					{
						field: "slots[0].items[0]",
						issueType: "transcription_error",
						observation: "Poha transcribed as Pohe",
						fixSuggestion: "Rename to Poha",
					},
				],
			};
			const llm = createMockLlm({ data: verifyOutput });
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "breakfast", items: ["Pohe"] }],
			};

			await pass2.execute(ctx);

			expect(ctx.verificationStatus).toBe("repair_required");
			expect(ctx.verificationSummary).toBe("Missed dinner slot and misspelled dish");
			expect(ctx.discrepancies).toHaveLength(2);
			expect(ctx.discrepancies[0].issueType).toBe("omission");
			expect(ctx.discrepancies[1].issueType).toBe("transcription_error");
			expect(ctx.requiresRepair()).toBe(true);
			expect(ctx.isUnfixable()).toBe(false);
		});

		it("handles unfixable verdict for blurry or illegible media", async () => {
			const verifyOutput: Pass2VerificationOutput = {
				status: "unfixable",
				summary: "Media photo is too blurry to resolve menu items",
				discrepancies: [
					{
						field: "media",
						issueType: "illegible_source",
						observation: "Resolution below readable threshold",
					},
				],
			};
			const llm = createMockLlm({ data: verifyOutput });
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [],
			};

			await pass2.execute(ctx);

			expect(ctx.verificationStatus).toBe("unfixable");
			expect(ctx.verificationSummary).toBe("Media photo is too blurry to resolve menu items");
			expect(ctx.discrepancies).toHaveLength(1);
			expect(ctx.discrepancies[0].issueType).toBe("illegible_source");
			expect(ctx.requiresRepair()).toBe(false);
			expect(ctx.isUnfixable()).toBe(true);
		});
	});

	describe("Input Preparation & Multimodal Dispatch", () => {
		it("forwards rasterizedPages to LLM options", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			const page1 = Buffer.from("page-1-bytes");
			const page2 = Buffer.from("page-2-bytes");
			ctx.rasterizedPages = [page1, page2];
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [],
			};

			await pass2.execute(ctx);

			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				expect.any(String),
				expect.any(String),
				expect.objectContaining({
					images: [page1, page2],
				}),
			);
		});

		it("formats verification payload with menu extraction under audit", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob({
				textBody: "Special menu for festival",
				mediaFilename: "festive_menu.png",
				sentAt: new Date("2026-11-20T12:00:00Z"),
			});
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Gulab Jamun", "Poori"] }],
			};

			await pass2.execute(ctx);

			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("festive_menu.png"),
				expect.anything(),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("Special menu for festival"),
				expect.anything(),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("Gulab Jamun"),
				expect.anything(),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("2026-11-20T12:00:00.000Z"),
				expect.anything(),
			);
		});

		it("formats verification payload with announcement extraction under audit", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob({
				textBody: "Hostel lunch for 2028 batch",
				sentAt: new Date("2026-11-20T08:00:00Z"),
			});
			const ctx = new PipelineContext(job);
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["2028"],
							collegeBatches: ["ALL_OTHER_BATCHES"],
							note: null,
						},
					},
				],
			};

			await pass2.execute(ctx);

			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("location_split"),
				expect.anything(),
			);
			expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
				"Prompt for mess_ingestion:verify",
				expect.stringContaining("Hostel lunch for 2028 batch"),
				expect.anything(),
			);
		});
	});

	describe("Control Flow & Edge Cases", () => {
		it("fast-exits when ctx.classification is unsupported", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "unsupported";

			await pass2.execute(ctx);

			expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
			expect(ctx.verificationStatus).toBeNull();
			expect(ctx.accumulator.getSteps()).toHaveLength(0);
		});

		it("throws when AbortSignal is already aborted", async () => {
			const llm = createMockLlm();
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";

			const controller = new AbortController();
			controller.abort();

			await expect(pass2.execute(ctx, controller.signal)).rejects.toThrow();
			expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
		});

		it("throws when LLM does not support structured response generation", async () => {
			const llm: LLMPort = {
				generateResponse: vi.fn(),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";

			await expect(pass2.execute(ctx)).rejects.toThrow(
				"LLM does not support structured response generation",
			);
		});

		it("parses rawContent JSON when data is missing in LLM response", async () => {
			const rawJson = JSON.stringify({
				status: "no_issues",
				summary: "Parsed from raw content",
				discrepancies: [],
			});
			const llm: LLMPort = {
				generateResponse: vi.fn(),
				generateStructuredResponse: vi.fn().mockResolvedValue({
					rawContent: rawJson,
					data: undefined,
					usage: { cachedPromptTokens: 100, uncachedPromptTokens: 50, completionTokens: 20 },
					finishReason: "stop",
					model: "deepseek-flash",
				}),
			};
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = { vendor: "cheftalk_regular", slots: [] };

			await pass2.execute(ctx);

			expect(ctx.verificationStatus).toBe("no_issues");
			expect(ctx.verificationSummary).toBe("Parsed from raw content");
		});

		it("throws when LLM returns invalid verification status", async () => {
			const llm = createMockLlm({
				data: { status: "unknown_status" as any, summary: "bad", discrepancies: [] },
			});
			const promptRegistry = createMockPromptRegistry();
			const pass2 = new MessPipelinePass2Verify(llm, promptRegistry);

			const job = createJob();
			const ctx = new PipelineContext(job);
			ctx.classification = "menu";
			ctx.extractedMenu = { vendor: "cheftalk_regular", slots: [] };

			await expect(pass2.execute(ctx)).rejects.toThrow("Invalid verification status received");
		});
	});
});
