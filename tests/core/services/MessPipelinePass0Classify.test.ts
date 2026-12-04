import { describe, expect, it, vi } from "vitest";
import { MessPipelinePass0Classify } from "../../../src/core/services/MessPipelinePass0Classify";
import { MessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { PipelineContext } from "../../../src/core/entities/PipelineContext";
import type { LLMPort, StructuredLLMResponse } from "../../../src/core/ports/LLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";

function createJob(overrides: Partial<ConstructorParameters<typeof MessInboxJob>[0]> = {}) {
	return new MessInboxJob({
		id: "wamid-test-123",
		senderJid: "919876543210@s.whatsapp.net",
		messageType: "text",
		textBody: "Today lunch in hostel for all batches",
		mediaBuffer: null,
		mediaMimeType: null,
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		status: "processing",
		...overrides,
	});
}

function createMockPromptRegistry(overrides: Partial<PromptRegistryPort> = {}): PromptRegistryPort {
	return {
		getPrompt: vi.fn().mockResolvedValue({
			id: 42,
			promptText:
				"You are a mess classifier. Classify message into menu, announcement, unsupported.",
			version: 1,
			sha256: "abc123sha",
		}),
		registerPrompt: vi.fn().mockResolvedValue({ id: 42, version: 1 }),
		...overrides,
	};
}

function createMockLlm(
	response: Partial<StructuredLLMResponse<{ classification: string; reasoning?: string }>> = {},
): LLMPort {
	return {
		generateResponse: vi.fn(),
		generateStructuredResponse: vi.fn().mockResolvedValue({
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
	it("classifies unsupported messages and records telemetry in accumulator", async () => {
		const llm = createMockLlm({
			data: {
				classification: "unsupported",
				reasoning: "Non-operational chatter",
			},
			rawContent: JSON.stringify({
				classification: "unsupported",
				reasoning: "Non-operational chatter",
			}),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob({ textBody: "Hey guys anyone playing badminton?" });
		const ctx = new PipelineContext(job);

		await pass0.execute(ctx);

		expect(ctx.classification).toBe("unsupported");
		expect(ctx.isNoise()).toBe(true);

		const steps = ctx.accumulator.getSteps();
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
			reasoningContent: "Non-operational chatter",
		});
		expect(steps[0].costUsd).toBeGreaterThan(0);
		expect(ctx.accumulator.getTotalCostUsd()).toBe(steps[0].costUsd);
	});

	it("prefers result.reasoning (model CoT) over JSON output.reasoning when present", async () => {
		const llm = createMockLlm({
			reasoning: "Full chain of thought from model",
			data: {
				classification: "menu",
				reasoning: "Short JSON summary",
			},
			rawContent: JSON.stringify({
				classification: "menu",
				reasoning: "Short JSON summary",
			}),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);
		const ctx = new PipelineContext(createJob());

		await pass0.execute(ctx);

		expect(ctx.accumulator.getSteps()[0]?.reasoningContent).toBe(
			"Full chain of thought from model",
		);
	});

	it("classifies menu messages and records telemetry in accumulator", async () => {
		const llm = createMockLlm({
			data: {
				classification: "menu",
				reasoning: "Weekly breakfast lunch dinner menu",
			},
			rawContent: JSON.stringify({
				classification: "menu",
				reasoning: "Weekly breakfast lunch dinner menu",
			}),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob({ textBody: "Weekly Menu: Monday to Sunday" });
		const ctx = new PipelineContext(job);

		await pass0.execute(ctx);

		expect(ctx.classification).toBe("menu");
		expect(ctx.isNoise()).toBe(false);

		const steps = ctx.accumulator.getSteps();
		expect(steps).toHaveLength(1);
		expect(steps[0].stepName).toBe("classify");
		expect(steps[0].outputTokens).toBe(50);
	});

	it("classifies announcement messages and records telemetry in accumulator", async () => {
		const llm = createMockLlm({
			data: {
				classification: "announcement",
				reasoning: "Dinner timing shifted by 30 mins",
			},
			rawContent: JSON.stringify({
				classification: "announcement",
				reasoning: "Dinner timing shifted by 30 mins",
			}),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob({
			textBody: "Notice: Today dinner will start at 8:00 PM instead of 7:30 PM.",
		});
		const ctx = new PipelineContext(job);

		await pass0.execute(ctx);

		expect(ctx.classification).toBe("announcement");
		expect(ctx.isNoise()).toBe(false);
	});

	it("forwards rasterizedPages to LLM for multimodal classification", async () => {
		const llm = createMockLlm({
			data: { classification: "menu", reasoning: "Menu image" },
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const imageBuffer = Buffer.from("fake-png-menu-bytes");
		const job = createJob({
			messageType: "media",
			mediaMimeType: "image/png",
			mediaBuffer: imageBuffer,
			textBody: null,
		});
		const ctx = new PipelineContext(job);
		ctx.rasterizedPages = [imageBuffer];

		await pass0.execute(ctx);

		expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
			expect.any(String),
			expect.any(String),
			expect.objectContaining({
				images: [imageBuffer],
			}),
		);
	});

	it("formats prompt input from normalized text body", async () => {
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob({
			textBody: "  Special dinner for Diwali  ",
		});
		const ctx = new PipelineContext(job);
		ctx.normalizedTextBody = "Special dinner for Diwali";

		await pass0.execute(ctx);

		expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
			expect.stringContaining("mess classifier"),
			"Text Body: Special dinner for Diwali",
			expect.any(Object),
		);
	});

	it("parses JSON from rawContent when data is not explicitly provided", async () => {
		const llm = createMockLlm({
			data: undefined,
			rawContent: JSON.stringify({
				classification: "menu",
				reasoning: "Parsed from raw JSON string",
			}),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob();
		const ctx = new PipelineContext(job);

		await pass0.execute(ctx);

		expect(ctx.classification).toBe("menu");
	});

	it("throws error if LLM returns invalid classification category", async () => {
		const llm = createMockLlm({
			data: {
				classification: "invalid_category",
			},
			rawContent: JSON.stringify({ classification: "invalid_category" }),
		});
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob();
		const ctx = new PipelineContext(job);

		await expect(pass0.execute(ctx)).rejects.toThrow(
			"Invalid classification received: invalid_category",
		);
	});

	it("throws error if LLM adapter does not support generateStructuredResponse", async () => {
		const llm: LLMPort = {
			generateResponse: vi.fn(),
		};
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob();
		const ctx = new PipelineContext(job);

		await expect(pass0.execute(ctx)).rejects.toThrow(
			"LLM does not support structured response generation",
		);
	});

	it("aborts immediately if AbortSignal is pre-aborted", async () => {
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob();
		const ctx = new PipelineContext(job);

		const controller = new AbortController();
		controller.abort();

		await expect(pass0.execute(ctx, controller.signal)).rejects.toThrow();
		expect(promptRegistry.getPrompt).not.toHaveBeenCalled();
		expect(llm.generateStructuredResponse).not.toHaveBeenCalled();
	});

	it("forwards AbortSignal to LLM call", async () => {
		const llm = createMockLlm();
		const promptRegistry = createMockPromptRegistry();
		const pass0 = new MessPipelinePass0Classify(llm, promptRegistry);

		const job = createJob();
		const ctx = new PipelineContext(job);

		const controller = new AbortController();

		await pass0.execute(ctx, controller.signal);

		expect(llm.generateStructuredResponse).toHaveBeenCalledWith(
			expect.any(String),
			expect.any(String),
			expect.objectContaining({
				signal: controller.signal,
			}),
		);
	});
});
