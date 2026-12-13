import OpenAI from "openai";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { DeepseekLLMAdapter } from "../../../../src/adapters/outbound/llm/DeepseekLLMAdapter";
import { LLMAuthenticationError, LLMRateLimitError } from "../../../../src/core/errors/LLMErrors";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import type { ToolDefinition } from "../../../../src/core/ports/ToolRegistryPort";

interface MockOpenAIConfig {
	apiKey: string;
	baseURL: string;
}

interface MockOpenAIInstance {
	apiKey: string;
	baseURL: string;
	chat: { completions: { create: typeof mockCreate } };
}

const { mockCreate } = vi.hoisted(() => ({
	mockCreate: vi.fn(),
}));

vi.mock("openai", () => ({
	default: vi.fn().mockImplementation(function (
		this: MockOpenAIInstance,
		config: MockOpenAIConfig,
	) {
		this.apiKey = config.apiKey;
		this.baseURL = config.baseURL;
		this.chat = { completions: { create: mockCreate } };
		return this;
	}),
}));

function createMockLogger(): LoggerPort {
	const logger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn(() => logger),
	};
	return logger;
}

describe("DeepseekLLMAdapter Coordinator", () => {
	let mockLogger: LoggerPort;

	beforeEach(() => {
		vi.clearAllMocks();
		mockLogger = createMockLogger();
	});

	it("coordinates mapper, SDK, and parser for text response using default config", async () => {
		mockCreate.mockResolvedValueOnce({
			choices: [{ finish_reason: "stop", message: { content: "Mock answer" } }],
		});

		const adapter = new DeepseekLLMAdapter("test-key", mockLogger);
		const response = await adapter.completeChat({
			systemPrompt: "System prompt",
			messages: [],
			tools: [],
		});

		expect(OpenAI).toHaveBeenCalledWith({
			apiKey: "test-key",
			baseURL: "https://api.deepseek.com",
		});
		expect(response).toEqual({
			type: "text",
			content: "Mock answer",
			reasoning: undefined,
		});
		expect(mockCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "deepseek-flash",
				messages: [{ role: "system", content: "System prompt" }],
				tools: undefined,
				tool_choice: undefined,
				n: 1,
			}),
		);
		expect(mockLogger.debug).toHaveBeenCalledWith(
			"Sending request to Deepseek LLM",
			expect.objectContaining({ model: "deepseek-flash", messageCount: 1 }),
		);
	});

	it("passes tool definitions and tool_choice: auto to client completions with n: 1", async () => {
		mockCreate.mockResolvedValueOnce({
			choices: [
				{
					finish_reason: "tool_calls",
					message: {
						tool_calls: [
							{
								id: "call_1",
								type: "function",
								function: { name: "calc", arguments: '{"expr":"1+1"}' },
							},
						],
					},
				},
			],
		});

		const adapter = new DeepseekLLMAdapter("test-key", mockLogger);
		const tools: ToolDefinition[] = [
			{ name: "calc", description: "calculate", schema: { type: "object" } },
		];
		const response = await adapter.completeChat({
			systemPrompt: "System",
			messages: [],
			tools,
		});

		expect(response.type).toBe("tool_calls");
		expect(mockCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				tools: [
					{
						type: "function",
						function: { name: "calc", description: "calculate", parameters: { type: "object" } },
					},
				],
				tool_choice: "auto",
				n: 1,
			}),
		);
	});

	it("translates and throws domain errors on completeChat failure", async () => {
		mockCreate.mockRejectedValueOnce({ status: 401, message: "Invalid API Key" });

		const adapter = new DeepseekLLMAdapter("bad-key", mockLogger);
		await expect(
			adapter.completeChat({ systemPrompt: "System", messages: [], tools: [] }),
		).rejects.toThrow(LLMAuthenticationError);
	});

	it("forwards custom baseURL and model to OpenAI client and requests", async () => {
		mockCreate.mockResolvedValueOnce({
			choices: [{ finish_reason: "stop", message: { content: "Custom ok" } }],
		});

		const adapter = new DeepseekLLMAdapter("custom-key", mockLogger, {
			baseURL: "https://custom.deepseek.com",
			model: "custom-model",
		});

		const response = await adapter.completeChat({
			systemPrompt: "System",
			messages: [],
			tools: [],
		});

		expect(OpenAI).toHaveBeenCalledWith({
			apiKey: "custom-key",
			baseURL: "https://custom.deepseek.com",
		});
		expect(response).toEqual({
			type: "text",
			content: "Custom ok",
			reasoning: undefined,
		});
		expect(mockCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "custom-model",
				n: 1,
			}),
		);
	});

	it("serializes structured input, logs debug context, and forwards signal in completeJson", async () => {
		mockCreate.mockResolvedValueOnce({
			model: "custom-model",
			choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
		});

		const controller = new AbortController();
		const adapter = new DeepseekLLMAdapter("test-key", mockLogger, { model: "custom-model" });
		const response = await adapter.completeJson({
			systemPrompt: "Classify JSON",
			input: { textBody: "Lunch menu" },
			signal: controller.signal,
		});

		expect(response.data).toEqual({ ok: true });
		expect(mockLogger.debug).toHaveBeenCalledWith("Sending JSON request to Deepseek LLM", {
			model: "custom-model",
			messageCount: 2,
			imageCount: 0,
		});
		expect(mockCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "custom-model",
				messages: [
					{ role: "system", content: "Classify JSON" },
					{ role: "user", content: '{\n  "textBody": "Lunch menu"\n}' },
				],
				response_format: { type: "json_object" },
				temperature: 0,
			}),
			{ signal: controller.signal },
		);
	});

	it("translates and throws domain errors on completeJson failure", async () => {
		mockCreate.mockRejectedValueOnce({ status: 429, message: "Rate limit reached" });

		const adapter = new DeepseekLLMAdapter("test-key", mockLogger);
		await expect(
			adapter.completeJson({
				systemPrompt: "Classify JSON",
				input: { textBody: "Lunch menu" },
			}),
		).rejects.toThrow(LLMRateLimitError);
	});
});
