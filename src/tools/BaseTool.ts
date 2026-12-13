/**
 * Abstract base class bridging the Zod-free `Tool` port contract with
 * Zod argument validation and JSON Schema serialization.
 */

import { z } from "zod";
import type {
	Tool,
	ToolDefinition,
	ToolExecutionContext,
	ToolResult,
} from "../core/ports/ToolRegistryPort";

export abstract class BaseTool<TSchema extends z.ZodObject> implements Tool {
	abstract readonly name: string;
	abstract readonly description: string;
	protected abstract readonly schema: TSchema;

	private cachedDefinition?: ToolDefinition;

	get definition(): ToolDefinition {
		// Subclass fields initialize after super(), so definition must be cached lazily here.
		if (!this.cachedDefinition) {
			this.cachedDefinition = {
				name: this.name,
				description: this.description,
				schema: z.toJSONSchema(this.schema),
			};
		}
		return this.cachedDefinition;
	}

	/**
	 * Validates raw LLM arguments before running business logic.
	 * Invalid arguments return a non-terminal error result instead of throwing
	 * so the LLM can inspect the feedback and self-correct on the next turn.
	 */
	async execute(
		args: Readonly<Record<string, unknown>>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		const parsed = this.schema.safeParse(args);
		if (!parsed.success) {
			return {
				content: `Error: Invalid tool arguments: ${z.prettifyError(parsed.error)}`,
				isTerminal: false,
			};
		}
		return this.run(parsed.data, context);
	}

	/** Executes tool behavior with validated, typed arguments. */
	protected abstract run(
		args: z.infer<TSchema>,
		context: ToolExecutionContext,
	): Promise<ToolResult>;
}
