import type OpenAI from "openai";
import { describe, it, expect, vi } from "vitest";
import {
	extractReasoning,
	parseOpenAIResponse,
} from "../../../../src/adapters/outbound/llm/DeepseekResponseParser";
import { LLMError } from "../../../../src/core/errors/LLMErrors";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";

interface StubMessage {
	content?: string | null;
	reasoning_content?: string | null;
	reasoning?: string | null;
	tool_calls?: Array<
		| { id: string; type: "function"; function: { name: string; arguments: string } }
		| { id: string; type: "custom"; custom: { name: string; input: string } }
	>;
}

function makeCompletion(
	message: StubMessage,
	finishReason: OpenAI.Chat.ChatCompletion.Choice["finish_reason"] = "stop",
): OpenAI.Chat.ChatCompletion {
	return {
		id: "cmp-test",
		object: "chat.completion",
		created: 1700000000,
		model: "deepseek-flash",
		choices: [
			{
				index: 0,
				finish_reason: finishReason,
				logprobs: null,
				message: {
					role: "assistant",
					refusal: null,
					content: message.content ?? null,
					...message,
				} as OpenAI.Chat.ChatCompletionMessage,
			},
		],
	};
}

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

describe("DeepseekResponseParser", () => {
	describe("extractReasoning", () => {
		it("extracts reasoning_content or reasoning fallback and ignores blank values", () => {
			expect(extractReasoning({ reasoning_content: "Thought trace" })).toBe("Thought trace");
			expect(extractReasoning({ reasoning: "Gateway reasoning" })).toBe("Gateway reasoning");
			expect(extractReasoning({ reasoning_content: "   \n  " })).toBeUndefined();
			expect(extractReasoning({ reasoning_content: "" })).toBeUndefined();
			expect(extractReasoning(null)).toBeUndefined();
			expect(extractReasoning(undefined)).toBeUndefined();
		});
	});

	it("parses text response with reasoning_content and logs debug summary", () => {
		const logger = createMockLogger();
		const raw = makeCompletion({ content: "Hello", reasoning_content: "Thought trace" });

		const parsed = parseOpenAIResponse(raw, logger);
		expect(parsed).toEqual({
			type: "text",
			content: "Hello",
			reasoning: "Thought trace",
		});
		expect(logger.debug).toHaveBeenCalledWith("Received response from Deepseek LLM", {
			hasToolCall: false,
			hasReasoning: true,
		});
	});

	it("parses text response without reasoning_content and normalizes null content to empty string", () => {
		expect(parseOpenAIResponse(makeCompletion({ content: "Hello world" }))).toEqual({
			type: "text",
			content: "Hello world",
			reasoning: undefined,
		});
		expect(parseOpenAIResponse(makeCompletion({ content: null }))).toEqual({
			type: "text",
			content: "",
			reasoning: undefined,
		});
	});

	it("ignores non-function tool calls and falls back to text response", () => {
		const raw = makeCompletion({
			content: "Plain reply",
			tool_calls: [{ id: "custom_1", type: "custom", custom: { name: "x", input: "{}" } }],
		});

		expect(parseOpenAIResponse(raw)).toEqual({
			type: "text",
			content: "Plain reply",
			reasoning: undefined,
		});
	});

	it("parses tool calls with valid JSON arguments into ValidToolCallRequest", () => {
		const logger = createMockLogger();
		const raw = makeCompletion(
			{
				reasoning_content: "Need to compute",
				tool_calls: [
					{
						id: "c1",
						type: "function",
						function: { name: "calc", arguments: '{"expr":"2+2"}' },
					},
				],
			},
			"tool_calls",
		);

		const parsed = parseOpenAIResponse(raw, logger);
		expect(parsed).toEqual({
			type: "tool_calls",
			reasoning: "Need to compute",
			content: undefined,
			toolCalls: [{ type: "valid", id: "c1", name: "calc", arguments: { expr: "2+2" } }],
		});
		expect(logger.debug).toHaveBeenCalledWith("Received response from Deepseek LLM", {
			hasToolCall: true,
			toolCallCount: 1,
			hasReasoning: true,
			hasContent: false,
		});
	});

	it("parses tool calls with both reasoning_content and natural content without conflation", () => {
		const raw = makeCompletion(
			{
				reasoning_content: "Let me calculate this.",
				content: "Calculating your expression...",
				tool_calls: [
					{
						id: "c1",
						type: "function",
						function: { name: "calc", arguments: '{"expr":"2+2"}' },
					},
				],
			},
			"tool_calls",
		);

		const parsed = parseOpenAIResponse(raw);
		expect(parsed.type).toBe("tool_calls");
		if (parsed.type === "tool_calls") {
			expect(parsed.reasoning).toBe("Let me calculate this.");
			expect(parsed.content).toBe("Calculating your expression...");
			expect(parsed.toolCalls).toHaveLength(1);
		}
	});

	it("omits whitespace-only content and does not treat natural content as reasoning", () => {
		const raw = makeCompletion(
			{
				content: "   ",
				tool_calls: [
					{
						id: "c1",
						type: "function",
						function: { name: "search", arguments: '{"q":"weather"}' },
					},
				],
			},
			"tool_calls",
		);

		const parsed = parseOpenAIResponse(raw);
		expect(parsed.type).toBe("tool_calls");
		if (parsed.type === "tool_calls") {
			expect(parsed.reasoning).toBeUndefined();
			expect(parsed.content).toBeUndefined();
		}
	});

	it("parses tool call with empty or whitespace arguments into ValidToolCallRequest with empty object", () => {
		const raw = makeCompletion(
			{
				tool_calls: [
					{ id: "c1", type: "function", function: { name: "calc", arguments: "" } },
					{ id: "c2", type: "function", function: { name: "status", arguments: "   " } },
				],
			},
			"tool_calls",
		);

		const parsed = parseOpenAIResponse(raw);
		expect(parsed.type).toBe("tool_calls");
		if (parsed.type === "tool_calls") {
			expect(parsed.toolCalls).toEqual([
				{ type: "valid", id: "c1", name: "calc", arguments: {} },
				{ type: "valid", id: "c2", name: "status", arguments: {} },
			]);
		}
	});

	it("parses malformed JSON arguments into MalformedToolCallRequest without throwing", () => {
		const raw = makeCompletion(
			{
				tool_calls: [
					{ id: "c2", type: "function", function: { name: "calc", arguments: '{"expr": 2+' } },
				],
			},
			"tool_calls",
		);

		const parsed = parseOpenAIResponse(raw);
		expect(parsed.type).toBe("tool_calls");
		if (parsed.type === "tool_calls") {
			expect(parsed.toolCalls[0]).toMatchObject({
				type: "malformed",
				id: "c2",
				name: "calc",
				rawArguments: '{"expr": 2+',
			});
			if (parsed.toolCalls[0].type === "malformed") {
				expect(parsed.toolCalls[0].parseError).toBeTruthy();
			}
		}
	});

	const nonObjectJsonCases = [
		{ label: "JSON array", rawArguments: "[1, 2, 3]" },
		{ label: "JSON string", rawArguments: '"just a string"' },
		{ label: "JSON null", rawArguments: "null" },
		{ label: "JSON number", rawArguments: "42" },
		{ label: "JSON boolean", rawArguments: "true" },
	] as const;

	it.each(nonObjectJsonCases)(
		"treats $label tool arguments as MalformedToolCallRequest",
		({ rawArguments }) => {
			const raw = makeCompletion(
				{
					tool_calls: [
						{ id: "c3", type: "function", function: { name: "calc", arguments: rawArguments } },
					],
				},
				"tool_calls",
			);

			const parsed = parseOpenAIResponse(raw);
			expect(parsed.type).toBe("tool_calls");
			if (parsed.type === "tool_calls") {
				expect(parsed.toolCalls[0]).toEqual({
					type: "malformed",
					id: "c3",
					name: "calc",
					rawArguments,
					parseError: "Tool arguments must be a JSON object",
				});
			}
		},
	);

	it("throws LLMError if choices array is empty or message is missing", () => {
		expect(() =>
			parseOpenAIResponse({ choices: [] } as unknown as OpenAI.Chat.ChatCompletion),
		).toThrow(LLMError);
		expect(() =>
			parseOpenAIResponse({ choices: [{}] } as unknown as OpenAI.Chat.ChatCompletion),
		).toThrow(LLMError);
		expect(() => parseOpenAIResponse({} as unknown as OpenAI.Chat.ChatCompletion)).toThrow(
			LLMError,
		);
	});
});
