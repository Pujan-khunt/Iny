/**
 * Result returned by a tool execution.
 * When `isTerminal` is true and all batch tools succeed, the AgentLoop
 * returns the tool output directly without further LLM synthesis.
 */
export interface ToolResult {
	readonly content: string;
	readonly isTerminal: boolean;
}

/**
 * Read-only JSON Schema metadata describing a tool for LLM function declarations.
 * Separates schema declaration from tool execution.
 */
export interface ToolDefinition {
	readonly name: string;
	readonly description: string;
	readonly schema: Readonly<Record<string, unknown>>;
}

/** Caller execution context passed to every tool invocation. */
export interface ToolExecutionContext {
	readonly userId: number;
}

/** Executable tool combining its serialized definition with an async execution handler. */
export interface Tool {
	readonly definition: ToolDefinition;
	execute(
		args: Readonly<Record<string, unknown>>,
		context: ToolExecutionContext,
	): Promise<ToolResult>;
}

/**
 * Outbound port for tool discovery and execution.
 * Decouples core agent orchestration from concrete tool implementations.
 */
export interface ToolRegistryPort {
	/** Retrieves read-only JSON Schema definitions for all registered tools. */
	getToolDefinitions(): readonly ToolDefinition[];

	/** Executes a registered tool by name with validated arguments and caller context. */
	executeTool(
		name: string,
		args: Readonly<Record<string, unknown>>,
		context: ToolExecutionContext,
	): Promise<ToolResult>;
}
