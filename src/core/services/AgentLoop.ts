/**
 * Bounded multi-turn LLM reasoning and tool-calling loop.
 * Loads the active system prompt with IST temporal grounding, executes tool batches
 * in parallel, short-circuits on all-terminal tool batches, and forces a final text
 * synthesis if the iteration limit is reached.
 */

import type {
	AssistantTextMessage,
	AssistantToolCallMessage,
	Message,
	ToolResultMessage,
	UserMessage,
} from "../entities/Message";
import type { ToolCallRequest } from "../entities/ToolCallRequest";
import type { ChatLLMPort } from "../ports/ChatLLMPort";
import type { LoggerPort } from "../ports/LoggerPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import type { ToolRegistryPort } from "../ports/ToolRegistryPort";
import { formatISTLocaleTimestamp } from "../utils/Temporal";

const DEFAULT_MAX_TOOL_ITERATIONS = 5;
const TERMINAL_OUTPUT_SEPARATOR = "\n\n---\n\n";
const EMPTY_RESPONSE_FALLBACK = "I apologize, but I was unable to formulate a response.";
const MAX_ITERATIONS_FALLBACK =
	"I've reached the maximum number of tool iterations and was unable to complete your request.";

export interface AgentLoopConfig {
	readonly maxToolIterations?: number;
}

export interface AgentLoopResult {
	readonly finalText: string;
	readonly sessionMessages: readonly Message[];
}

interface ToolCallExecution {
	readonly message: ToolResultMessage;
	readonly isTerminal: boolean;
}

function createAssistantTextMessage(content: string, reasoning?: string): AssistantTextMessage {
	return {
		role: "assistant",
		content,
		reasoning,
	};
}

function createAssistantToolCallMessage(
	toolCalls: readonly ToolCallRequest[],
	content?: string,
	reasoning?: string,
): AssistantToolCallMessage {
	return {
		role: "assistant",
		toolCalls,
		content,
		reasoning,
	};
}

function createToolResultMessage(toolCallId: string, content: string): ToolResultMessage {
	return {
		role: "tool",
		toolCallId,
		content,
	};
}

function isTerminalBatch(executions: readonly ToolCallExecution[]): boolean {
	return executions.length > 0 && executions.every((execution) => execution.isTerminal);
}

export class AgentLoop {
	private readonly maxToolIterations: number;

	constructor(
		private readonly llm: ChatLLMPort,
		private readonly registry: ToolRegistryPort,
		private readonly promptRegistry: PromptRegistryPort,
		config?: AgentLoopConfig,
	) {
		this.maxToolIterations = config?.maxToolIterations ?? DEFAULT_MAX_TOOL_ITERATIONS;
	}

	async run(
		userMessage: UserMessage,
		history: readonly Message[],
		log: LoggerPort,
	): Promise<AgentLoopResult> {
		const systemPrompt = await this.buildSystemPrompt(userMessage.timestamp);
		const tools = this.registry.getToolDefinitions();
		const session: Message[] = [userMessage];
		const { userId } = userMessage;

		for (let iteration = 0; iteration < this.maxToolIterations; iteration++) {
			const response = await this.llm.completeChat({
				systemPrompt,
				messages: [...history, ...session],
				tools,
			});

			if (response.reasoning?.trim()) {
				log.debug("Model reasoning step", { reasoning: response.reasoning, iteration });
			}

			if (response.type === "text") {
				const finalText = response.content.trim() || EMPTY_RESPONSE_FALLBACK;
				session.push(createAssistantTextMessage(finalText, response.reasoning));
				return { finalText, sessionMessages: session };
			}

			session.push(
				createAssistantToolCallMessage(response.toolCalls, response.content, response.reasoning),
			);

			const executions = await Promise.all(
				response.toolCalls.map((toolCall) => this.executeToolCall(userId, toolCall, log)),
			);
			session.push(...executions.map((execution) => execution.message));

			if (isTerminalBatch(executions)) {
				const finalText = executions
					.map((execution) => execution.message.content)
					.join(TERMINAL_OUTPUT_SEPARATOR);
				session.push(createAssistantTextMessage(finalText));
				return { finalText, sessionMessages: session };
			}
		}

		const finalMessage = await this.forceFinalResponse(systemPrompt, [...history, ...session], log);
		session.push(finalMessage);
		return { finalText: finalMessage.content, sessionMessages: session };
	}

	private async buildSystemPrompt(messageTimestamp: Date): Promise<string> {
		const { promptText } = await this.promptRegistry.getPrompt("agent", "system");
		if (!promptText.trim()) {
			throw new Error("AgentLoop requires a non-empty systemPrompt");
		}
		const currentTime = formatISTLocaleTimestamp(messageTimestamp);
		return `${promptText}\n\n[Current Time (IST): ${currentTime}]`;
	}

	private async executeToolCall(
		userId: number,
		toolCall: ToolCallRequest,
		log: LoggerPort,
	): Promise<ToolCallExecution> {
		if (toolCall.type === "malformed") {
			log.warn("Tool call arguments were malformed", {
				toolName: toolCall.name,
				parseError: toolCall.parseError,
			});
			const errorText = `Error executing tool '${toolCall.name}': Failed to parse tool arguments: ${toolCall.parseError}`;
			return {
				message: createToolResultMessage(toolCall.id, errorText),
				isTerminal: false,
			};
		}

		try {
			log.info("Executing tool call", { toolName: toolCall.name });
			const result = await this.registry.executeTool(toolCall.name, toolCall.arguments, {
				userId,
			});
			return {
				message: createToolResultMessage(toolCall.id, result.content),
				isTerminal: result.isTerminal,
			};
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : String(error);
			log.warn("Tool execution failed", { error, toolName: toolCall.name });
			const errorText = `Error executing tool '${toolCall.name}': ${errorMessage}`;
			return {
				message: createToolResultMessage(toolCall.id, errorText),
				isTerminal: false,
			};
		}
	}

	private async forceFinalResponse(
		systemPrompt: string,
		messages: readonly Message[],
		log: LoggerPort,
	): Promise<AssistantTextMessage> {
		log.warn("Max tool iterations reached, forcing synthesis", {
			maxIterations: this.maxToolIterations,
		});

		const response = await this.llm.completeChat({
			systemPrompt,
			messages,
			tools: [],
		});

		if (response.reasoning?.trim()) {
			log.debug("Model circuit-breaker reasoning step", { reasoning: response.reasoning });
		}

		let finalText = MAX_ITERATIONS_FALLBACK;
		if (response.type === "text" && response.content.trim() !== "") {
			finalText = response.content.trim();
		}

		return createAssistantTextMessage(finalText, response.reasoning);
	}
}
