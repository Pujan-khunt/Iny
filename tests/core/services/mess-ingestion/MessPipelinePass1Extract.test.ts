import { describe, expect, it, vi } from "vitest";
import type { JsonLLMPort, JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import { ExecutionAccumulator } from "../../../../src/core/services/mess-ingestion/ExecutionAccumulator";
import { MessPipelinePass1Extract } from "../../../../src/core/services/mess-ingestion/MessPipelinePass1Extract";
import type { PreparedMedia } from "../../../../src/core/services/mess-ingestion/ModalityPreparer";

function createMedia(overrides: Partial<PreparedMedia> = {}): PreparedMedia {
	return {
		textBody: "Please find attached schedule",
		rasterizedPages: [],
		extractedDocument: null,
		...overrides,
	};
}

function createMockPromptRegistry(): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockImplementation((subsystem: string, name: string) =>
			Promise.resolve({
				id: name === "extract_menu" ? 101 : 102,
				promptText: `Prompt for ${subsystem}:${name}`,
				version: 1,
				sha256: `sha-${name}`,
			}),
		),
	};
}

function createMockLlm(response: Partial<JsonLLMResponse> = {}): JsonLLMPort {
	return {
		completeJson: vi.fn().mockResolvedValue({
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
	const sentAt = new Date("2026-11-20T10:00:00Z");

	it("extracts menu with extract_menu prompt, forwards media, normalizes payload, and records step 2", async () => {
		const page = Buffer.from("fake-png-page-1");
		const llm = createMockLlm({
			data: {
				vendor: "cheftalk_jain",
				slots: [{ mealDate: "2029-11-20", mealSlot: "breakfast", items: ["Boiled Egg", "Tea"] }],
			},
			reasoning: "Extracted 1 breakfast slot",
		});
		const promptRegistry = createMockPromptRegistry();
		const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);
		const accumulator = new ExecutionAccumulator();

		const payload = await pass1.extract(
			sentAt,
			createMedia({
				rasterizedPages: [page],
				extractedDocument: { kind: "pdf_text", text: "LOBIYA MASALA" },
			}),
			"menu",
			accumulator,
		);

		expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "extract_menu");
		expect(llm.completeJson).toHaveBeenCalledWith({
			systemPrompt: "Prompt for mess_ingestion:extract_menu",
			input: {
				sentAt: "2026-11-20 15:30 IST",
				textBody: "Please find attached schedule",
				pdfEmbeddedText: "LOBIYA MASALA",
			},
			images: [page],
			signal: undefined,
		});
		expect(payload).toEqual({
			kind: "menu",
			data: {
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2026-11-20", mealSlot: "breakfast", items: ["Boiled Egg", "Tea"] }],
			},
		});

		const steps = accumulator.getSteps();
		expect(steps).toHaveLength(1);
		expect(steps[0]).toMatchObject({
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: 101,
			reasoningContent: "Extracted 1 breakfast slot",
		});
	});

	it("extracts announcements with extract_announcement prompt and returns wrapper-free ExtractedPayload", async () => {
		const llm = createMockLlm({
			data: {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2029-11-20",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["2024 batch", "2025 A,C"],
							collegeBatches: ["ALL_OTHER_BATCHES"],
							note: null,
						},
					},
				],
			},
		});
		const promptRegistry = createMockPromptRegistry();
		const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);
		const accumulator = new ExecutionAccumulator();

		const payload = await pass1.extract(
			sentAt,
			createMedia({ textBody: "Lunch split" }),
			"announcement",
			accumulator,
		);

		expect(promptRegistry.getPrompt).toHaveBeenCalledWith("mess_ingestion", "extract_announcement");
		expect(llm.completeJson).toHaveBeenCalledWith({
			systemPrompt: "Prompt for mess_ingestion:extract_announcement",
			input: {
				sentAt: "2026-11-20 15:30 IST",
				textBody: "Lunch split",
			},
			images: undefined,
			signal: undefined,
		});
		expect(payload).toEqual({
			kind: "announcement",
			data: [
				{
					announcementType: "location_split",
					mealDate: "2026-11-20",
					mealSlot: "lunch",
					vendor: null,
					details: {
						hostelBatches: ["2028", "2029 A", "2029 C"],
						collegeBatches: ["ALL_OTHER_BATCHES"],
						note: null,
					},
				},
			],
		});
		expect(accumulator.getSteps()[0]?.promptVersionId).toBe(102);
	});

	it("rejects malformed LLM output with Zod diagnostic error without recording telemetry", async () => {
		const pass1 = new MessPipelinePass1Extract(
			createMockLlm({ data: { vendor: "invalid_vendor", slots: [] } }),
			createMockPromptRegistry(),
		);
		const accumulator = new ExecutionAccumulator();

		await expect(pass1.extract(sentAt, createMedia(), "menu", accumulator)).rejects.toThrow(
			/Pass 1 menu extraction: vendor:/,
		);
		expect(accumulator.getSteps()).toHaveLength(0);
	});

	it("aborts before I/O when signal is pre-aborted and forwards signal to LLM", async () => {
		const preAborted = new AbortController();
		preAborted.abort();
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass1 = new MessPipelinePass1Extract(llm, promptRegistry);

		await expect(
			pass1.extract(sentAt, createMedia(), "menu", new ExecutionAccumulator(), preAborted.signal),
		).rejects.toThrow();
		expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
		expect(llm.completeJson).not.toHaveBeenCalled();

		const activeController = new AbortController();
		const validLlm = createMockLlm({ data: { vendor: "tcb", slots: [] } });
		await new MessPipelinePass1Extract(validLlm, promptRegistry).extract(
			sentAt,
			createMedia(),
			"menu",
			new ExecutionAccumulator(),
			activeController.signal,
		);
		expect(validLlm.completeJson).toHaveBeenCalledWith(
			expect.objectContaining({ signal: activeController.signal }),
		);
	});
});
