import { Message, UserMessage, ToolResultMessage } from "../entities/Message";
import { ToolCallRequest } from "../entities/ToolCallRequest";
import type { ChatLLMPort } from "../ports/ChatLLMPort";
import { ToolRegistryPort, ToolDefinition, ToolResult } from "../ports/ToolRegistryPort";
import type { PromptRegistryPort } from "../ports/PromptRegistryPort";
import { LoggerPort } from "../ports/LoggerPort";
import { formatISTLocaleTimestamp } from "../utils/Temporal";

/** Configuration options for the iterative agent loop. */
export interface AgentLoopConfig {
	readonly maxToolIterations?: number;
}
/** Outcome of the agent loop execution including final text, reasoning, and session history. */
export interface AgentLoopResult {
	finalText: string;
	reasoning: string[];
	sessionMessages: Message[];
}
interface ToolExecutionOutcome {
	readonly message: ToolResultMessage;
	readonly toolResult: ToolResult;
	readonly isError: boolean;
}
const shouldTerminateEarly = (outcomes: readonly ToolExecutionOutcome[]): boolean =>
	outcomes.length > 0 && outcomes.every((o) => !o.isError && o.toolResult.isTerminal === true);
const formatTerminalToolOutputs = (outcomes: readonly ToolExecutionOutcome[]): string =>
	outcomes.map((o) => o.toolResult.content).join("\n\n---\n\n");
const toResult = (
	userId: number,
	content: string,
	reasoning: string[],
	session: Message[],
	resReasoning?: string,
): AgentLoopResult => {
	session.push({
		id: crypto.randomUUID(),
		userId,
		role: "assistant",
		content,
		reasoning: resReasoning,
		timestamp: new Date(),
	});
	return { finalText: content, reasoning, sessionMessages: session };
};
const createToolOutcome = (
	userId: number,
	tc: ToolCallRequest,
	content: string,
	isError: boolean,
	res?: ToolResult,
): ToolExecutionOutcome => ({
	message: {
		id: crypto.randomUUID(),
		userId,
		role: "tool",
		toolCallId: tc.id,
		name: tc.name,
		content,
		timestamp: new Date(),
	},
	toolResult: res ?? { content, isTerminal: false },
	isError,
});

/** Multi-turn tool-calling LLM reasoning loop orchestrator. */
export class AgentLoop {
	private readonly maxIters: number;

	constructor(
		private readonly llm: ChatLLMPort,
		private readonly registry: ToolRegistryPort,
		private readonly promptRegistry: PromptRegistryPort,
		config?: AgentLoopConfig,
	) {
		this.maxIters = config?.maxToolIterations ?? 5;
	}

	/** Executes the conversational loop until text is synthesized or iterations expire. */
	async run(
		userMessage: UserMessage,
		history: Message[],
		tools: readonly ToolDefinition[],
		log: LoggerPort,
	): Promise<AgentLoopResult> {
		const { promptText } = await this.promptRegistry.getPrompt("agent", "system");
		if (!promptText.trim()) {
			throw new Error("AgentLoop requires a non-empty systemPrompt");
		}
		const currentTime = formatISTLocaleTimestamp(userMessage.timestamp);
		const prompt = `${promptText}\n\n[Current Time (IST): ${currentTime}]`;
		const session: Message[] = [userMessage];
		const reasoning: string[] = [];
		const { userId } = userMessage;

		for (let i = 0; i < this.maxIters; i++) {
			const res = await this.llm.completeChat({
				systemPrompt: prompt,
				messages: [...history, ...session],
				tools,
			});
			if (res.reasoning?.trim()) {
				reasoning.push(res.reasoning);
				log.debug("Model reasoning step", { reasoning: res.reasoning, iteration: i });
			}
			if (res.type === "text") {
				const text = res.content.trim() || "I apologize, but I was unable to formulate a response.";
				return toResult(userId, text, reasoning, session, res.reasoning);
			}
			session.push({
				id: crypto.randomUUID(),
				userId,
				role: "assistant",
				toolCalls: res.toolCalls,
				content: res.content,
				reasoning: res.reasoning,
				timestamp: new Date(),
			});
			const outcomes = await Promise.all(
				res.toolCalls.map((tc) => this.executeToolCall(userId, tc, log)),
			);
			session.push(...outcomes.map((o) => o.message));
			if (shouldTerminateEarly(outcomes)) {
				return toResult(userId, formatTerminalToolOutputs(outcomes), reasoning, session);
			}
		}

		const msgs = [...history, ...session];
		return this.circuitBreaker(userId, msgs, tools, log, reasoning, prompt, session);
	}

	private async executeToolCall(
		userId: number,
		tc: ToolCallRequest,
		log: LoggerPort,
	): Promise<ToolExecutionOutcome> {
		if (tc.type === "malformed") {
			log.warn("Tool call arguments were malformed", {
				toolName: tc.name,
				parseError: tc.parseError,
			});
			const err = `Error executing tool '${tc.name}': Failed to parse tool arguments: ${tc.parseError}`;
			return createToolOutcome(userId, tc, err, true);
		}
		try {
			log.info("Executing tool call", { toolName: tc.name });
			const res = await this.registry.executeTool(tc.name, tc.arguments, { userId });
			return createToolOutcome(userId, tc, res.content, false, res);
		} catch (error) {
			const msg = error instanceof Error ? error.message : String(error);
			log.warn("Tool execution failed", { error, toolName: tc.name });
			return createToolOutcome(userId, tc, `Error executing tool '${tc.name}': ${msg}`, true);
		}
	}

	private async circuitBreaker(
		userId: number,
		msgs: Message[],
		tools: readonly ToolDefinition[],
		log: LoggerPort,
		reasoning: string[],
		prompt: string,
		session: Message[],
	): Promise<AgentLoopResult> {
		log.warn("Max tool iterations reached, forcing synthesis", {
			maxIterations: this.maxIters,
		});
		const forced = await this.llm.completeChat({
			systemPrompt: prompt,
			messages: msgs,
			tools: [],
		});
		if (forced.reasoning?.trim()) {
			reasoning.push(forced.reasoning);
			log.debug("Model circuit-breaker reasoning step", { reasoning: forced.reasoning });
		}
		const fallback =
			"I've reached the maximum number of tool iterations and was unable to complete your request.";
		const text = (forced.type === "text" && forced.content.trim()) || fallback;
		return toResult(userId, text, reasoning, session, forced.reasoning);
	}
}
