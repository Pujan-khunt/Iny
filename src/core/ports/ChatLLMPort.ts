import type { Message } from "../entities/Message";
import type { ToolCallRequest } from "../entities/ToolCallRequest";
import type { ToolDefinition } from "./ToolRegistryPort";

export interface ToolCallDecision {
	readonly type: "tool_calls";
	readonly toolCalls: readonly ToolCallRequest[];
	readonly content?: string;
	readonly reasoning?: string;
}

export interface TextResponseDecision {
	readonly type: "text";
	readonly content: string;
	readonly reasoning?: string;
}

export type ChatLLMResponse = ToolCallDecision | TextResponseDecision;

export interface ChatCompletionParams {
	readonly systemPrompt: string;
	readonly messages: readonly Message[];
	readonly tools: readonly ToolDefinition[];
}

/** Outbound port for conversational text and tool-call completions. */
export interface ChatLLMPort {
	completeChat(params: ChatCompletionParams): Promise<ChatLLMResponse>;
}
