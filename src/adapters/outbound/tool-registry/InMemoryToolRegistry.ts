/**
 * Outbound adapter implementing ToolRegistryPort using an in-memory Map.
 *
 * In Hexagonal Architecture, this adapter manages the lifecycle and execution
 * of executable tools available to domain use cases (such as AgentLoop and
 * HandleIncomingUserMessage). It strictly encapsulates internal tool instances:
 * callers discover tool capabilities via read-only ToolDefinition metadata and
 * execute tools polymorphically through executeTool.
 */

import type {
	Tool,
	ToolDefinition,
	ToolExecutionContext,
	ToolRegistryPort,
	ToolResult,
} from "../../../core/ports/ToolRegistryPort";
import type { LoggerPort } from "../../../core/ports/LoggerPort";

/**
 * In-memory registry for storing, discovering, and dispatching tool executions.
 */
export class InMemoryToolRegistry implements ToolRegistryPort {
	private readonly tools = new Map<string, Tool>();

	constructor(private readonly logger: LoggerPort) {}

	/**
	 * Registers a tool instance into the registry.
	 *
	 * @param tool The executable tool to register.
	 * @throws {Error} If a tool with the same name is already registered.
	 */
	register(tool: Tool): void {
		const { name } = tool.definition;
		if (this.tools.has(name)) {
			throw new Error(`Tool with name '${name}' is already registered.`);
		}
		this.tools.set(name, tool);
		this.logger.debug("Tool registered", { toolName: name });
	}

	/**
	 * Retrieves read-only JSON Schema definitions for all registered tools,
	 * without exposing execution logic.
	 */
	getToolDefinitions(): readonly ToolDefinition[] {
		return Array.from(this.tools.values(), (tool) => tool.definition);
	}

	/**
	 * Executes a registered tool by name with validated arguments and context.
	 *
	 * @throws {Error} If the requested tool name is not registered.
	 */
	async executeTool(
		name: string,
		args: Readonly<Record<string, unknown>>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const tool = this.tools.get(name);
		if (!tool) {
			throw new Error(`Tool "${name}" not found.`);
		}
		return await tool.execute(args, context);
	}
}
