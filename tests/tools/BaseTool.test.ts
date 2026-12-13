import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { BaseTool } from "../../src/tools/BaseTool";
import type { ToolExecutionContext, ToolResult } from "../../src/core/ports/ToolRegistryPort";

const testSchema = z.object({
	query: z.string().min(1),
	limit: z.number().default(5),
});

class ConcreteTestTool extends BaseTool<typeof testSchema> {
	readonly name = "test_tool";
	readonly description = "A test tool implementation";
	protected readonly schema = testSchema;
	readonly runSpy = vi.fn<(args: z.infer<typeof testSchema>, ctx: ToolExecutionContext) => void>();

	constructor(private isTerminal = false) {
		super();
	}

	protected async run(
		args: z.infer<typeof testSchema>,
		context: ToolExecutionContext,
	): Promise<ToolResult> {
		this.runSpy(args, context);
		return {
			content: `Result for query: ${args.query}`,
			isTerminal: this.isTerminal,
		};
	}
}

describe("BaseTool", () => {
	it("exposes and caches definition with JSON schema matching Zod schema", () => {
		const tool = new ConcreteTestTool();
		const def = tool.definition;

		expect(def.name).toBe("test_tool");
		expect(def.description).toBe("A test tool implementation");
		expect(def.schema).toHaveProperty("type", "object");
		expect(tool.definition).toBe(def);
	});

	it("forwards validated, defaulted args and context to run() and returns ToolResult", async () => {
		const tool = new ConcreteTestTool(true);
		const result = await tool.execute({ query: "hello" }, { userId: 42 });

		expect(tool.runSpy).toHaveBeenCalledWith({ query: "hello", limit: 5 }, { userId: 42 });
		expect(result).toEqual({
			content: "Result for query: hello",
			isTerminal: true,
		});
	});

	it("returns non-terminal error ToolResult and skips run() when schema validation fails", async () => {
		const tool = new ConcreteTestTool();
		const result = await tool.execute({}, { userId: 1 });

		expect(tool.runSpy).not.toHaveBeenCalled();
		expect(result.isTerminal).toBe(false);
		expect(result.content).toContain("Error: Invalid tool arguments");
	});
});
