import { describe, expect, it, vi } from "vitest";
import type { JsonLLMPort, JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import { ExecutionAccumulator } from "../../../../src/core/services/mess-ingestion/ExecutionAccumulator";
import {
	MessPipelinePass0Classify,
	type MessClassification,
} from "../../../../src/core/services/mess-ingestion/MessPipelinePass0Classify";
import type { PreparedMedia } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

function createMedia(overrides: Partial<PreparedMedia> = {}): PreparedMedia {
	return {
		textBody: "Today lunch in hostel for all batches",
		rasterizedPages: [],
		extractedDocument: null,
		...overrides,
	};
}

function createMockPromptRegistry(overrides: Partial<PromptRegistryPort> = {}): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockResolvedValue({
			id: 42,
			promptText: "You are a mess classifier.",
			version: 1,
			sha256: "abc123sha",
		}),
		...overrides,
	};
}

function createMockLlm(response: Partial<JsonLLMResponse> = {}): JsonLLMPort {
	return {
		completeJson: vi.fn().mockResolvedValue({
			rawContent: JSON.stringify({
				classification: "menu",
				reasoning: "Contains lunch schedule",
			}),
			data: {
				classification: "menu",
				reasoning: "Contains lunch schedule",
			},
			usage: {
				cachedPromptTokens: 1000,
				uncachedPromptTokens: 200,
				completionTokens: 50,
				reasoningTokens: 10,
			},
			finishReason: "stop",
			model: "deepseek-flash",
			...response,
		}),
	};
}

describe("MessPipelinePass0Classify", () => {
	const validCategories: readonly MessClassification[] = ["menu", "announcement", "unsupported"];

	it.each(validCategories)(
		"classifies %s messages and records step 1 telemetry",
		async (category) => {
			const llm = createMockLlm({
				data: { classification: category, reasoning: `Reason for ${category}` },
				rawContent: JSON.stringify({
					classification: category,
					reasoning: `Reason for ${category}`,
				}),
			});
			const pass0 = new MessPipelinePass0Classify(llm, createMockPromptRegistry());
			const accumulator = new ExecutionAccumulator();

			const classification = await pass0.classify(createMedia(), accumulator);

			expect(classification).toBe(category);
			const steps = accumulator.getSteps();
			expect(steps).toHaveLength(1);
			expect(steps[0]).toMatchObject({
				stepNumber: 1,
				stepName: "classify",
				promptVersionId: 42,
				model: "deepseek-flash",
				finishReason: "stop",
				cachedPromptTokens: 1000,
				uncachedPromptTokens: 200,
				reasoningTokens: 10,
				outputTokens: 50,
				reasoningContent: `Reason for ${category}`,
			});
			expect(steps[0]?.costUsd).toBeGreaterThan(0);
		},
	);

	it("prefers result.reasoning (model CoT) over JSON output.reasoning and parses rawContent fallback", async () => {
		const pass0WithCot = new MessPipelinePass0Classify(
			createMockLlm({
				reasoning: "Full chain of thought from model",
				data: { classification: "menu", reasoning: "Short JSON summary" },
			}),
			createMockPromptRegistry(),
		);
		const acc1 = new ExecutionAccumulator();
		await pass0WithCot.classify(createMedia(), acc1);
		expect(acc1.getSteps()[0]?.reasoningContent).toBe("Full chain of thought from model");

		const pass0RawOnly = new MessPipelinePass0Classify(
			createMockLlm({
				data: undefined,
				rawContent: JSON.stringify({
					classification: "announcement",
					reasoning: "Parsed from raw JSON string",
				}),
			}),
			createMockPromptRegistry(),
		);
		const acc2 = new ExecutionAccumulator();
		expect(await pass0RawOnly.classify(createMedia(), acc2)).toBe("announcement");
		expect(acc2.getSteps()[0]?.reasoningContent).toBe("Parsed from raw JSON string");
	});

	it("forwards source metadata (without sentAt), rasterizedPages, and AbortSignal to LLM", async () => {
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);
		const page = Buffer.from("fake-png-menu-bytes");
		const controller = new AbortController();

		await pass0.classify(
			createMedia({
				textBody: "Special dinner for Diwali",
				extractedDocument: { kind: "pdf_text", text: "LOBIYA" },
				rasterizedPages: [page],
			}),
			new ExecutionAccumulator(),
			controller.signal,
		);

		expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "classify");
		expect(llm.completeJson).toHaveBeenCalledWith({
			systemPrompt: "You are a mess classifier.",
			input: { textBody: "Special dinner for Diwali", pdfEmbeddedText: "LOBIYA" },
			images: [page],
			signal: controller.signal,
		});
	});

	it("throws Zod diagnostic error on invalid classification and aborts before I/O when pre-aborted", async () => {
		const invalidLlm = createMockLlm({
			data: { classification: "invalid_category" },
		});
		const pass0Invalid = new MessPipelinePass0Classify(invalidLlm, createMockPromptRegistry());
		await expect(pass0Invalid.classify(createMedia(), new ExecutionAccumulator())).rejects.toThrow(
			/Pass 0 classification: classification:/,
		);

		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);
		const controller = new AbortController();
		controller.abort();

		await expect(
			pass0.classify(createMedia(), new ExecutionAccumulator(), controller.signal),
		).rejects.toThrow();
		expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
		expect(llm.completeJson).not.toHaveBeenCalled();
	});
});
