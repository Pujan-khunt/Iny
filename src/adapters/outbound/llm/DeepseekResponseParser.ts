/**
 * Inbound wire parser for ChatLLMPort responses.
 * Validates OpenAI/DeepSeek ChatCompletion payloads, extracts chain-of-thought reasoning,
 * and parses function tool calls into ValidToolCallRequest or MalformedToolCallRequest.
 */

import type OpenAI from "openai";
import type { ToolCallRequest } from "../../../core/entities/ToolCallRequest";
import { LLMError } from "../../../core/errors/LLMErrors";
import type { ChatLLMResponse } from "../../../core/ports/ChatLLMPort";
import type { LoggerPort } from "../../../core/ports/LoggerPort";

type FunctionToolCall = Extract<OpenAI.Chat.ChatCompletionMessageToolCall, { type: "function" }>;

type DeepseekChatCompletionMessage = OpenAI.Chat.ChatCompletionMessage & {
	reasoning_content?: string | null;
	reasoning?: string | null;
};

/** Extracts non-blank chain-of-thought text from `reasoning_content` or gateway `reasoning`. */
export function extractReasoning(message: unknown): string | undefined {
	if (typeof message !== "object" || message === null) {
		return undefined;
	}
	const record = message as { reasoning_content?: unknown; reasoning?: unknown };
	const raw = record.reasoning_content ?? record.reasoning;
	return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSingleToolCall(tc: FunctionToolCall): ToolCallRequest {
	const raw = tc.function.arguments;
	if (!raw || raw.trim() === "") {
		return {
			type: "valid",
			id: tc.id,
			name: tc.function.name,
			arguments: {},
		};
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (err) {
		const parseError = err instanceof Error ? err.message : String(err);
		return {
			type: "malformed",
			id: tc.id,
			name: tc.function.name,
			rawArguments: raw,
			parseError,
		};
	}

	if (!isJsonObject(parsed)) {
		return {
			type: "malformed",
			id: tc.id,
			name: tc.function.name,
			rawArguments: raw,
			parseError: "Tool arguments must be a JSON object",
		};
	}

	return {
		type: "valid",
		id: tc.id,
		name: tc.function.name,
		arguments: parsed,
	};
}

function parseToolCalls(functionCalls: readonly FunctionToolCall[]): ToolCallRequest[] {
	return functionCalls.map(parseSingleToolCall);
}

function createToolCallsResponse(
	responseMessage: DeepseekChatCompletionMessage,
	functionCalls: readonly FunctionToolCall[],
	reasoning?: string,
	logger?: LoggerPort,
): ChatLLMResponse {
	const rawContent = responseMessage.content;
	const content =
		typeof rawContent === "string" && rawContent.trim() !== "" ? rawContent : undefined;
	const toolCalls = parseToolCalls(functionCalls);

	logger?.debug("Received response from Deepseek LLM", {
		hasToolCall: true,
		toolCallCount: toolCalls.length,
		hasReasoning: Boolean(reasoning),
		hasContent: Boolean(content),
	});

	return {
		type: "tool_calls",
		toolCalls,
		content,
		reasoning,
	};
}

function createTextResponse(
	responseMessage: DeepseekChatCompletionMessage,
	reasoning?: string,
	logger?: LoggerPort,
): ChatLLMResponse {
	const content = responseMessage.content ?? "";

	logger?.debug("Received response from Deepseek LLM", {
		hasToolCall: false,
		hasReasoning: Boolean(reasoning),
	});

	return {
		type: "text",
		content,
		reasoning,
	};
}

/** Parses an OpenAI ChatCompletion payload into a domain `ChatLLMResponse`. */
export function parseOpenAIResponse(
	response: OpenAI.Chat.ChatCompletion,
	logger?: LoggerPort,
): ChatLLMResponse {
	const choice = response.choices?.[0];
	const responseMessage = choice?.message as DeepseekChatCompletionMessage | undefined;

	if (!choice || !responseMessage) {
		throw new LLMError("No message returned from LLM provider");
	}

	const reasoning = extractReasoning(responseMessage);
	const functionCalls =
		responseMessage.tool_calls?.filter((tc): tc is FunctionToolCall => tc.type === "function") ??
		[];

	if (functionCalls.length > 0) {
		return createToolCallsResponse(responseMessage, functionCalls, reasoning, logger);
	}

	return createTextResponse(responseMessage, reasoning, logger);
}
