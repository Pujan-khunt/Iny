/**
 * Outbound wire mapper for ChatLLMPort requests.
 * Translates system prompts, domain Message history, and ToolDefinition schemas
 * into OpenAI/DeepSeek ChatCompletion request parameters.
 */

import type OpenAI from "openai";
import type {
	AssistantMessage,
	Message,
	ToolResultMessage,
	UserMessage,
} from "../../../core/entities/Message";
import type { ToolDefinition } from "../../../core/ports/ToolRegistryPort";
import { formatISTCompactTimestamp } from "../../../core/utils/Temporal";

export type DeepseekAssistantMessageParam = OpenAI.Chat.ChatCompletionAssistantMessageParam & {
	reasoning_content?: string | null;
};

/** Maps a system prompt and chronological domain messages into OpenAI message parameters. */
export function mapDomainMessagesToOpenAI(
	systemPrompt: string,
	messages: readonly Message[],
): OpenAI.Chat.ChatCompletionMessageParam[] {
	const lastUserIndex = findLastUserIndex(messages);
	return [
		{ role: "system", content: systemPrompt },
		...messages.map((msg, index) => mapSingleMessage(msg, index === lastUserIndex)),
	];
}

function findLastUserIndex(messages: readonly Message[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === "user") return i;
	}
	return -1;
}

function mapSingleMessage(msg: Message, isLatest: boolean): OpenAI.Chat.ChatCompletionMessageParam {
	switch (msg.role) {
		case "user":
			return mapUserMessage(msg, isLatest);
		case "assistant":
			return mapAssistantMessage(msg);
		case "tool":
			return mapToolResultMessage(msg);
		default:
			return assertNever(msg);
	}
}

function mapUserMessage(
	msg: UserMessage,
	isLatest: boolean,
): OpenAI.Chat.ChatCompletionUserMessageParam {
	// Only historical user messages get [Sent: ...]; AgentLoop already grounds the active turn
	// via [Current Time (IST): ...] in the system prompt, and tool-loop turns follow it.
	const prefix = isLatest ? "" : `[Sent: ${formatISTCompactTimestamp(msg.timestamp)}] `;
	return {
		role: "user",
		content: `${prefix}${msg.content}`,
	};
}

function mapAssistantMessage(msg: AssistantMessage): DeepseekAssistantMessageParam {
	// Preserve empty strings ("") as well as non-empty reasoning for DeepSeek thinking-mode replay.
	const reasoning = typeof msg.reasoning === "string" ? { reasoning_content: msg.reasoning } : {};

	if (msg.toolCalls !== undefined) {
		const hasContent = typeof msg.content === "string" && msg.content.trim() !== "";
		return {
			role: "assistant",
			content: hasContent ? msg.content : null,
			tool_calls: msg.toolCalls.map((tc) => ({
				id: tc.id,
				type: "function" as const,
				function: {
					name: tc.name,
					arguments: tc.type === "valid" ? JSON.stringify(tc.arguments) : tc.rawArguments,
				},
			})),
			...reasoning,
		};
	}

	return {
		role: "assistant",
		content: msg.content,
		...reasoning,
	};
}

function mapToolResultMessage(msg: ToolResultMessage): OpenAI.Chat.ChatCompletionToolMessageParam {
	return {
		role: "tool",
		tool_call_id: msg.toolCallId,
		content: msg.content,
	};
}

function assertNever(x: never): never {
	throw new Error(`Unhandled message: ${JSON.stringify(x)}`);
}

/** Translates domain tool definitions into OpenAI function tools, or `undefined` when empty. */
export function mapToolDefinitionsToOpenAI(
	tools: readonly ToolDefinition[],
): OpenAI.Chat.ChatCompletionTool[] | undefined {
	// DeepSeek/OpenAI reject empty `tools: []`; returning undefined omits `tools` and `tool_choice`
	// (e.g. when AgentLoop forces a text-only final response).
	if (tools.length === 0) {
		return undefined;
	}
	return tools.map((tool) => ({
		type: "function" as const,
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.schema as OpenAI.FunctionParameters,
		},
	}));
}
