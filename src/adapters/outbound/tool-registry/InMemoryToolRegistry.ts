/**
 * In-memory adapter implementing `ToolRegistryPort` backed by a `Map<string, Tool>`.
 * Exposes read-only `ToolDefinition` metadata for LLM declarations and dispatches tool executions.
 */

import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type {
	Tool,
	ToolDefinition,
	ToolExecutionContext,
	ToolRegistryPort,
	ToolResult,
} from "../../../core/ports/ToolRegistryPort";

export class InMemoryToolRegistry implements ToolRegistryPort {
	private readonly tools = new Map<string, Tool>();

	constructor(private readonly logger: LoggerPort) {}

	/** Registers an executable tool by unique name. */
	register(tool: Tool): void {
		const { name } = tool.definition;
		if (this.tools.has(name)) {
			throw new Error(`Tool with name '${name}' is already registered.`);
		}
		this.tools.set(name, tool);
		this.logger.debug("Tool registered", { toolName: name });
	}

	/** Returns read-only JSON Schema definitions for all registered tools without execution handlers. */
	getToolDefinitions(): readonly ToolDefinition[] {
		return Array.from(this.tools.values(), (tool) => tool.definition);
	}

	/** Executes a registered tool by name and lets execution errors bubble directly to the caller. */
	async executeTool(
		name: string,
		args: Readonly<Record<string, unknown>>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const tool = this.tools.get(name);
		if (!tool) {
			throw new Error(`Tool "${name}" not found.`);
		}
		return tool.execute(args, context);
	}
}
