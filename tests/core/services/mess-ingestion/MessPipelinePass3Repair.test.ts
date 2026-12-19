import { describe, expect, it, vi } from "vitest";
import type { JsonLLMPort, JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import { ExecutionAccumulator } from "../../../../src/core/services/mess-ingestion/ExecutionAccumulator";
import type { ExtractedPayload } from "../../../../src/core/services/mess-ingestion/MessExtraction";
import type { Pass2Discrepancy } from "../../../../src/core/services/mess-ingestion/MessPipelinePass2Verify";
import { MessPipelinePass3Repair } from "../../../../src/core/services/mess-ingestion/MessPipelinePass3Repair";
import type { PreparedMedia } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

function createMedia(overrides: Partial<PreparedMedia> = {}): PreparedMedia {
	return {
		textBody: "Weekly menu attached with updates",
		rasterizedPages: [],
		extractedDocument: null,
		...overrides,
	};
}

function createMockPromptRegistry(): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockResolvedValue({
			id: 301,
			promptText: "Prompt for mess_ingestion:repair",
			version: 1,
			sha256: "sha-repair",
		}),
	};
}

function createMockLlm(response: Partial<JsonLLMResponse> = {}): JsonLLMPort {
	return {
		completeJson: vi.fn().mockResolvedValue({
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
	const sentAt = new Date("2026-11-20T10:00:00Z");

	it("repairs menu draft, re-applies normalizations, forwards media, and records step 4", async () => {
		const page = Buffer.from("page-1-bytes");
		const discrepancies: readonly Pass2Discrepancy[] = [
			{
				field: "slots[0]",
				issueType: "omission",
				observation: "Breakfast omitted",
				fixSuggestion: "Add breakfast with Chicken Omelette",
			},
		];
		const currentDraft: ExtractedPayload = {
			kind: "menu",
			data: {
				vendor: "cheftalk_jain",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Rice"] }],
			},
		};
		const llm = createMockLlm({
			data: {
				vendor: "cheftalk_jain",
				slots: [
					{ mealDate: "2029-11-20", mealSlot: "breakfast", items: ["Chicken Omelette"] },
					{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Rice"] },
				],
			},
			reasoning: "Restored breakfast slot",
		});
		const promptRegistry = createMockPromptRegistry();
		const pass3 = new MessPipelinePass3Repair(llm, promptRegistry);
		const accumulator = new ExecutionAccumulator();

		const repaired = await pass3.repair(
			sentAt,
			createMedia({
				rasterizedPages: [page],
				extractedDocument: { kind: "pdf_text", text: "DAL" },
			}),
			currentDraft,
			discrepancies,
			accumulator,
		);

		expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "repair");
		expect(llm.completeJson).toHaveBeenCalledWith({
			systemPrompt: "Prompt for mess_ingestion:repair",
			input: {
				source: {
					sentAt: "2026-11-20 15:30 IST",
					textBody: "Weekly menu attached with updates",
					pdfEmbeddedText: "DAL",
				},
				currentDraft: currentDraft.data,
				discrepancies,
			},
			images: [page],
			signal: undefined,
		});
		expect(repaired).toEqual({
			kind: "menu",
			data: {
				vendor: "cheftalk_regular",
				slots: [
					{ mealDate: "2026-11-20", mealSlot: "breakfast", items: ["Chicken Omelette"] },
					{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "Rice"] },
				],
			},
		});

		const steps = accumulator.getSteps();
		expect(steps).toHaveLength(1);
		expect(steps[0]).toMatchObject({
			stepNumber: 4,
			stepName: "repair",
			promptVersionId: 301,
			reasoningContent: "Restored breakfast slot",
		});
		expect(steps[0]?.costUsd).toBeGreaterThan(0);
	});

	it("wraps announcement draft on wire, repairs, and re-applies batch & date normalizations", async () => {
		const currentDraft: ExtractedPayload = {
			kind: "announcement",
			data: [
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
		const discrepancies: readonly Pass2Discrepancy[] = [
			{
				field: "announcements[0].details.hostelBatches",
				issueType: "transcription_error",
				observation: "Batch 2024 was misread",
			},
		];
		const llm = createMockLlm({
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
		const pass3 = new MessPipelinePass3Repair(llm, createMockPromptRegistry());
		const accumulator = new ExecutionAccumulator();

		const repaired = await pass3.repair(
			sentAt,
			createMedia({ textBody: "2024 batch lunch in hostel" }),
			currentDraft,
			discrepancies,
			accumulator,
		);

		expect(llm.completeJson).toHaveBeenCalledWith(
			expect.objectContaining({
				input: expect.objectContaining({
					currentDraft: { announcements: currentDraft.data },
				}),
				images: undefined,
			}),
		);
		expect(repaired).toEqual({
			kind: "announcement",
			data: [
				{
					announcementType: "location_split",
					mealDate: "2026-11-21",
					mealSlot: "lunch",
					vendor: null,
					details: {
						hostelBatches: ["2028"],
						collegeBatches: ["ALL_OTHER_BATCHES"],
						note: null,
					},
				},
			],
		});
	});

	it("parses rawContent fallback and rejects empty or malformed repair output", async () => {
		const rawPass3 = new MessPipelinePass3Repair(
			createMockLlm({
				data: undefined,
				rawContent: JSON.stringify({
					vendor: "tcb",
					slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Repaired Rice"] }],
				}),
			}),
			createMockPromptRegistry(),
		);
		const draft: ExtractedPayload = {
			kind: "menu",
			data: { vendor: "tcb", slots: [] },
		};

		const repaired = await rawPass3.repair(
			sentAt,
			createMedia(),
			draft,
			[],
			new ExecutionAccumulator(),
		);
		expect(repaired).toEqual({
			kind: "menu",
			data: {
				vendor: "tcb",
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Repaired Rice"] }],
			},
		});

		const emptyPass3 = new MessPipelinePass3Repair(
			createMockLlm({ data: undefined, rawContent: "" }),
			createMockPromptRegistry(),
		);
		const acc = new ExecutionAccumulator();
		await expect(emptyPass3.repair(sentAt, createMedia(), draft, [], acc)).rejects.toThrow(
			/Pass 3 menu repair: empty LLM response/,
		);
		expect(acc.getSteps()).toHaveLength(0);
	});

	it("aborts before I/O when signal is pre-aborted and forwards active signal to LLM", async () => {
		const preAborted = new AbortController();
		preAborted.abort();
		const llm = createMockLlm({ data: { vendor: "tcb", slots: [] } });
		const promptRegistry = createMockPromptRegistry();
		const draft: ExtractedPayload = { kind: "menu", data: { vendor: "tcb", slots: [] } };

		await expect(
			new MessPipelinePass3Repair(llm, promptRegistry).repair(
				sentAt,
				createMedia(),
				draft,
				[],
				new ExecutionAccumulator(),
				preAborted.signal,
			),
		).rejects.toThrow();
		expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
		expect(llm.completeJson).not.toHaveBeenCalled();

		const active = new AbortController();
		await new MessPipelinePass3Repair(llm, promptRegistry).repair(
			sentAt,
			createMedia(),
			draft,
			[],
			new ExecutionAccumulator(),
			active.signal,
		);
		expect(llm.completeJson).toHaveBeenCalledWith(
			expect.objectContaining({ signal: active.signal }),
		);
	});
});
