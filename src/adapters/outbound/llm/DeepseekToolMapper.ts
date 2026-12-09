import OpenAI from "openai";
import { ToolDefinition } from "../../../core/ports/ToolRegistryPort";

/**
 * Pure mapper translating domain ToolDefinition entities into OpenAI ChatCompletion tool definitions.
 *
 * @param tools Array of domain tool definitions available to the model.
 * @returns Array of OpenAI tools or undefined if empty.
 */
export function mapToolDefinitionsToOpenAI(
	tools: readonly ToolDefinition[],
): OpenAI.Chat.ChatCompletionTool[] | undefined {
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
