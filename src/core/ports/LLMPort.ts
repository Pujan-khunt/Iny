import { ToolDefinition } from "./ToolRegistryPort";
import { Message } from "../entities/Message";
import { ToolCallRequest } from "../entities/ToolCallRequest";

export interface BaseLLMDecision {
	reasoning?: string;
}

export interface ToolCallDecision extends BaseLLMDecision {
	type: "tool_calls";
	toolCalls: ToolCallRequest[];
	content?: string;
}

export interface TextResponseDecision extends BaseLLMDecision {
	type: "text";
	content: string;
}

export type LLMResponse = ToolCallDecision | TextResponseDecision;

export interface CreateToolCallDecisionParams {
	toolCalls: ToolCallRequest[];
	content?: string;
	reasoning?: string;
}

export interface CreateTextResponseDecisionParams {
	content: string;
	reasoning?: string;
}

export class LLMResponseFactory {
	private constructor() {}

	static createToolCalls(params: CreateToolCallDecisionParams): ToolCallDecision {
		return {
			type: "tool_calls",
			toolCalls: params.toolCalls,
			content: params.content,
			reasoning: params.reasoning,
		};
	}

	static createText(params: CreateTextResponseDecisionParams): TextResponseDecision {
		return {
			type: "text",
			content: params.content,
			reasoning: params.reasoning,
		};
	}
}

export interface GenerateResponseOptions {
	forcedSynthesis?: boolean;
	signal?: AbortSignal;
}

export interface LLMTokenUsage {
	cachedPromptTokens: number;
	uncachedPromptTokens: number;
	completionTokens: number;
	reasoningTokens?: number;
}

export interface StructuredLLMResponse<T = unknown> {
	rawContent: string;
	data?: T;
	reasoning?: string;
	usage: LLMTokenUsage;
	finishReason?: string;
	model?: string;
}

export interface GenerateStructuredResponseOptions {
	signal?: AbortSignal;
	images?: Buffer[];
	temperature?: number;
	maxTokens?: number;
}

export interface LLMPort {
	generateResponse(
		systemPrompt: string,
		messages: Message[],
		tools: ToolDefinition[],
		options?: GenerateResponseOptions,
	): Promise<LLMResponse>;

	generateStructuredResponse?<T = unknown>(
		systemPrompt: string,
		prompt: string,
		options?: GenerateStructuredResponseOptions,
	): Promise<StructuredLLMResponse<T>>;
}
