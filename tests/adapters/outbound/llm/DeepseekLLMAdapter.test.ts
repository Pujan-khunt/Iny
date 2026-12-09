import { describe, it, expect, vi, beforeEach } from "vitest";
import { DeepseekLLMAdapter } from "../../../../src/adapters/outbound/llm/DeepseekLLMAdapter";
import { LLMAuthenticationError } from "../../../../src/core/errors/LLMErrors";
import { ToolDefinition } from "../../../../src/core/ports/ToolRegistryPort";

const { mockCreate } = vi.hoisted(() => ({
	mockCreate: vi.fn(),
}));

vi.mock("openai", () => ({
	default: vi.fn().mockImplementation(function (this: any, config: any) {
		this.apiKey = config.apiKey;
		this.baseURL = config.baseURL;
		this.chat = { completions: { create: mockCreate } };
		return this;
	}),
}));

describe("DeepseekLLMAdapter Coordinator", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("should coordinate mapper, SDK, and parser for text response", async () => {
		mockCreate.mockResolvedValueOnce({
			choices: [{ finish_reason: "stop", message: { content: "Mock answer" } }],
		});

		const mockLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn(),
		};

		const adapter = new DeepseekLLMAdapter("test-key", {
			model: "custom-model",
			logger: mockLogger,
		});
		const response = await adapter.completeChat({
			systemPrompt: "System prompt",
			messages: [],
			tools: [],
		});

		expect(response).toEqual({
			type: "text",
			content: "Mock answer",
			reasoning: undefined,
		});
		expect(mockCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "custom-model",
				messages: [{ role: "system", content: "System prompt" }],
				tools: undefined,
				tool_choice: undefined,
				n: 1,
			}),
		);
		expect(mockLogger.debug).toHaveBeenCalledWith(
			"Sending request to Deepseek LLM",
			expect.objectContaining({ model: "custom-model" }),
		);
	});

	it("should pass tool definitions to client completions with n: 1", async () => {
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

		const adapter = new DeepseekLLMAdapter("test-key");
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

	it("should translate and throw error on client failure", async () => {
		mockCreate.mockRejectedValueOnce({ status: 401, message: "Invalid API Key" });

		const adapter = new DeepseekLLMAdapter("bad-key");
		await expect(
			adapter.completeChat({ systemPrompt: "System", messages: [], tools: [] }),
		).rejects.toThrow(LLMAuthenticationError);
	});

	it("should accept custom baseURL and model in options", async () => {
		mockCreate.mockResolvedValueOnce({
			choices: [{ finish_reason: "stop", message: { content: "Custom ok" } }],
		});

		const adapter = new DeepseekLLMAdapter("custom-key", {
			baseURL: "https://custom.deepseek.com",
			model: "custom-model",
		});

		const response = await adapter.completeChat({
			systemPrompt: "System",
			messages: [],
			tools: [],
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

	it("should serialize structured input and request JSON object format in completeJson", async () => {
		mockCreate.mockResolvedValueOnce({
			model: "custom-model",
			choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
			usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
		});

		const controller = new AbortController();
		const adapter = new DeepseekLLMAdapter("test-key", { model: "custom-model" });
		const response = await adapter.completeJson({
			systemPrompt: "Classify JSON",
			input: { textBody: "Lunch menu" },
			signal: controller.signal,
		});

		expect(response.data).toEqual({ ok: true });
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
});
