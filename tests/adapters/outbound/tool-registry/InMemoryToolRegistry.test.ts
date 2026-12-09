import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { InMemoryToolRegistry } from "../../../../src/adapters/outbound/tool-registry/InMemoryToolRegistry";
import type { Tool, ToolResult } from "../../../../src/core/ports/ToolRegistryPort";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import { BaseTool } from "../../../../src/tools/BaseTool";

describe("InMemoryToolRegistry", () => {
	let registry: InMemoryToolRegistry;
	let mockLogger: LoggerPort;
	let dummyTool: Tool;

	beforeEach(() => {
		mockLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};
		registry = new InMemoryToolRegistry(mockLogger);
		dummyTool = {
			definition: {
				name: "test_tool",
				description: "A test tool",
				schema: { type: "object", properties: {} },
			},
			execute: vi.fn().mockResolvedValue({ content: "tool success result", isTerminal: false }),
		};
	});

	it("should register a tool and return pure metadata without execute property in getToolDefinitions", () => {
		registry.register(dummyTool);

		const definitions = registry.getToolDefinitions();
		expect(definitions).toHaveLength(1);
		expect(definitions[0].name).toBe("test_tool");
		expect(definitions[0].description).toBe("A test tool");
		expect(definitions[0].schema).toEqual({ type: "object", properties: {} });
		expect((definitions[0] as unknown as Record<string, unknown>).execute).toBeUndefined();
	});

	it("returns serialized JSON Schema (not raw Zod internals) when a BaseTool subclass is registered", () => {
		const sampleSchema = z.object({
			city: z.string().describe("Target city name"),
		});
		class SampleTool extends BaseTool<typeof sampleSchema> {
			readonly name = "sample_tool";
			readonly description = "Sample tool";
			protected readonly schema = sampleSchema;
			protected async run(): Promise<ToolResult> {
				return { content: "ok", isTerminal: true };
			}
		}

		registry.register(new SampleTool());
		const definitions = registry.getToolDefinitions();
		expect(definitions).toHaveLength(1);
		expect(definitions[0].schema).toMatchObject({
			type: "object",
			properties: {
				city: {
					type: "string",
					description: "Target city name",
				},
			},
			required: ["city"],
		});
	});

	it("should throw an error when registering a duplicate tool name", () => {
		registry.register(dummyTool);

		expect(() => registry.register(dummyTool)).toThrow(
			"Tool with name 'test_tool' is already registered.",
		);
	});

	it("should execute a registered tool with provided arguments and context without duplicate logging", async () => {
		registry.register(dummyTool);

		const result = await registry.executeTool("test_tool", { key: "value" }, { userId: 1 });
		expect(dummyTool.execute).toHaveBeenCalledWith({ key: "value" }, { userId: 1 });
		expect(result).toEqual({ content: "tool success result", isTerminal: false });
		expect(mockLogger.error).not.toHaveBeenCalled();
	});

	it("should throw an error if tool is not found", async () => {
		await expect(registry.executeTool("unknown_tool", {}, { userId: 1 })).rejects.toThrow(
			'Tool "unknown_tool" not found.',
		);
	});

	it("should let execution errors bubble up directly without catch-and-rethrow logging", async () => {
		const failingTool: Tool = {
			definition: {
				name: "failing_tool",
				description: "Fails execution",
				schema: {},
			},
			execute: vi.fn().mockRejectedValue(new Error("Internal tool failure")),
		};

		registry.register(failingTool);

		await expect(registry.executeTool("failing_tool", {}, { userId: 1 })).rejects.toThrow(
			"Internal tool failure",
		);
		expect(mockLogger.error).not.toHaveBeenCalled();
	});

	it("should log debug message on tool registration", () => {
		registry.register(dummyTool);

		expect(mockLogger.debug).toHaveBeenCalledWith("Tool registered", { toolName: "test_tool" });
	});
});
