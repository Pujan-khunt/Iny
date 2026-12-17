import { describe, it, expect, vi, beforeEach } from "vitest";
import { InMemoryToolRegistry } from "../../../../src/adapters/outbound/tool-registry/InMemoryToolRegistry";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import type { Tool } from "../../../../src/core/ports/ToolRegistryPort";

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

	it("registers a tool and exposes pure metadata without an execute property", () => {
		registry.register(dummyTool);

		const definitions = registry.getToolDefinitions();
		expect(definitions).toHaveLength(1);
		expect(definitions[0]).toEqual({
			name: "test_tool",
			description: "A test tool",
			schema: { type: "object", properties: {} },
		});
		expect((definitions[0] as unknown as Record<string, unknown>).execute).toBeUndefined();
	});

	it("preserves registration order across multiple registered tools", () => {
		const secondTool: Tool = {
			definition: {
				name: "second_tool",
				description: "Second tool",
				schema: { type: "object", properties: { q: { type: "string" } } },
			},
			execute: vi.fn(),
		};

		registry.register(dummyTool);
		registry.register(secondTool);

		expect(registry.getToolDefinitions().map((d) => d.name)).toEqual(["test_tool", "second_tool"]);
	});

	it("logs a debug message when registering a tool", () => {
		registry.register(dummyTool);

		expect(mockLogger.debug).toHaveBeenCalledWith("Tool registered", { toolName: "test_tool" });
	});

	it("throws when registering a duplicate tool name", () => {
		registry.register(dummyTool);

		expect(() => registry.register(dummyTool)).toThrow(
			"Tool with name 'test_tool' is already registered.",
		);
	});

	it("executes a registered tool with provided arguments and context without extra error logs", async () => {
		registry.register(dummyTool);

		const result = await registry.executeTool("test_tool", { key: "value" }, { userId: 1 });
		expect(dummyTool.execute).toHaveBeenCalledWith({ key: "value" }, { userId: 1 });
		expect(result).toEqual({ content: "tool success result", isTerminal: false });
		expect(mockLogger.error).not.toHaveBeenCalled();
	});

	it("throws when executing an unregistered tool name", async () => {
		await expect(registry.executeTool("unknown_tool", {}, { userId: 1 })).rejects.toThrow(
			'Tool "unknown_tool" not found.',
		);
	});

	it("lets tool execution errors bubble directly without catch-and-rethrow logging", async () => {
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
});
