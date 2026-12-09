import { describe, it, expect, vi } from "vitest";
import { AgentLoop } from "../../../src/core/services/AgentLoop";
import { ToolRegistryPort } from "../../../src/core/ports/ToolRegistryPort";
import type { ChatLLMPort } from "../../../src/core/ports/ChatLLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";
import { LoggerPort } from "../../../src/core/ports/LoggerPort";
import type { AssistantTextMessage, UserMessage } from "../../../src/core/entities/Message";

describe("AgentLoop Early Termination (All-or-Nothing)", () => {
	const mockLogger: LoggerPort = {
		info: vi.fn(),
		error: vi.fn(),
		warn: vi.fn(),
		debug: vi.fn(),
		fatal: vi.fn(),
		child: () => mockLogger,
	};

	const mockPromptRegistry: PromptRegistryPort = {
		getPrompt: vi.fn().mockResolvedValue({
			id: 1,
			promptText: "Test prompt",
			version: 1,
			sha256: "sha-agent-system",
		}),
	};

	it("short-circuits LLM synthesis when a single terminal tool succeeds", async () => {
		const mockToolRegistry: ToolRegistryPort = {
			getToolDefinitions: vi.fn().mockReturnValue([]),
			executeTool: vi.fn().mockResolvedValue({
				content: "*LUNCH MENU*",
				isTerminal: true,
			}),
		};

		const mockLlm: ChatLLMPort = {
			completeChat: vi.fn().mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [
					{
						type: "valid",
						id: "call_1",
						name: "display_mess_card",
						arguments: {},
					},
				],
			}),
		};

		const loop = new AgentLoop(mockLlm, mockToolRegistry, mockPromptRegistry);
		const userMessage: UserMessage = {
			id: "user-msg-1",
			userId: 123,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "what is for lunch",
			timestamp: new Date(),
		};
		const result = await loop.run(userMessage, [], [], mockLogger);

		expect(mockLlm.completeChat).toHaveBeenCalledTimes(1);
		expect(result.finalText).toBe("*LUNCH MENU*");
		expect(result.sessionMessages).toHaveLength(4);
		expect(result.sessionMessages[0].role).toBe("user");
		expect(result.sessionMessages[1].role).toBe("assistant");
		expect(result.sessionMessages[2].role).toBe("tool");
		expect(result.sessionMessages[3].role).toBe("assistant");
		expect((result.sessionMessages[3] as AssistantTextMessage).content).toBe("*LUNCH MENU*");
	});

	it("concatenates outputs with canonical separator when multiple terminal tools succeed", async () => {
		const mockToolRegistry: ToolRegistryPort = {
			getToolDefinitions: vi.fn().mockReturnValue([]),
			executeTool: vi.fn().mockImplementation(async (name) => {
				if (name === "tool_a") {
					return { content: "Output A", isTerminal: true };
				}
				if (name === "tool_b") {
					return { content: "Output B", isTerminal: true };
				}
				throw new Error(`Tool "${name}" not found.`);
			}),
		};

		const mockLlm: ChatLLMPort = {
			completeChat: vi.fn().mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [
					{
						type: "valid",
						id: "call_a",
						name: "tool_a",
						arguments: {},
					},
					{
						type: "valid",
						id: "call_b",
						name: "tool_b",
						arguments: {},
					},
				],
			}),
		};

		const loop = new AgentLoop(mockLlm, mockToolRegistry, mockPromptRegistry);
		const userMessage: UserMessage = {
			id: "user-msg-2",
			userId: 123,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "run both terminal tools",
			timestamp: new Date(),
		};
		const result = await loop.run(userMessage, [], [], mockLogger);

		expect(mockLlm.completeChat).toHaveBeenCalledTimes(1);
		expect(result.finalText).toBe("Output A\n\n---\n\nOutput B");
		expect(result.sessionMessages).toHaveLength(5); // user, assistantToolCall, toolA, toolB, assistantText
		expect((result.sessionMessages[4] as AssistantTextMessage).content).toBe(
			"Output A\n\n---\n\nOutput B",
		);
	});

	it("falls back to 2nd round-trip LLM synthesis when a tool throws a runtime error", async () => {
		const mockToolRegistry: ToolRegistryPort = {
			getToolDefinitions: vi.fn().mockReturnValue([]),
			executeTool: vi.fn().mockImplementation(async (name) => {
				if (name === "terminal_tool") {
					return { content: "*LUNCH MENU*", isTerminal: true };
				}
				if (name === "failing_tool") {
					throw new Error("Database timeout");
				}
				throw new Error(`Tool "${name}" not found.`);
			}),
		};

		const mockLlm: ChatLLMPort = {
			completeChat: vi
				.fn()
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [
						{
							type: "valid",
							id: "call_1",
							name: "terminal_tool",
							arguments: {},
						},
						{
							type: "valid",
							id: "call_2",
							name: "failing_tool",
							arguments: {},
						},
					],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "Encountered a database timeout while fetching details.",
				}),
		};

		const loop = new AgentLoop(mockLlm, mockToolRegistry, mockPromptRegistry);
		const userMessage: UserMessage = {
			id: "user-msg-3",
			userId: 123,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "check lunch and details",
			timestamp: new Date(),
		};
		const result = await loop.run(userMessage, [], [], mockLogger);

		expect(mockLlm.completeChat).toHaveBeenCalledTimes(2);
		expect(result.finalText).toBe("Encountered a database timeout while fetching details.");
		expect(
			(result.sessionMessages[result.sessionMessages.length - 1] as AssistantTextMessage).content,
		).toBe("Encountered a database timeout while fetching details.");
	});

	it("falls back to 2nd round-trip LLM synthesis when any executed tool is non-terminal", async () => {
		const mockToolRegistry: ToolRegistryPort = {
			getToolDefinitions: vi.fn().mockReturnValue([]),
			executeTool: vi.fn().mockImplementation(async (name) => {
				if (name === "terminal_tool") {
					return { content: "*LUNCH MENU*", isTerminal: true };
				}
				if (name === "query_tool") {
					return { content: "Timing: 12:30 PM - 02:30 PM", isTerminal: false };
				}
				throw new Error(`Tool "${name}" not found.`);
			}),
		};

		const mockLlm: ChatLLMPort = {
			completeChat: vi
				.fn()
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [
						{
							type: "valid",
							id: "call_1",
							name: "terminal_tool",
							arguments: {},
						},
						{
							type: "valid",
							id: "call_2",
							name: "query_tool",
							arguments: {},
						},
					],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "Here is your lunch menu along with the timings.",
				}),
		};

		const loop = new AgentLoop(mockLlm, mockToolRegistry, mockPromptRegistry);
		const userMessage: UserMessage = {
			id: "user-msg-4",
			userId: 123,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "menu and timings",
			timestamp: new Date(),
		};
		const result = await loop.run(userMessage, [], [], mockLogger);

		expect(mockLlm.completeChat).toHaveBeenCalledTimes(2);
		expect(result.finalText).toBe("Here is your lunch menu along with the timings.");
	});

	it("falls back to 2nd round-trip LLM synthesis when a tool call has malformed arguments", async () => {
		const mockToolRegistry: ToolRegistryPort = {
			getToolDefinitions: vi.fn().mockReturnValue([]),
			executeTool: vi.fn().mockResolvedValue({
				content: "*LUNCH MENU*",
				isTerminal: true,
			}),
		};

		const mockLlm: ChatLLMPort = {
			completeChat: vi
				.fn()
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [
						{
							type: "valid",
							id: "call_1",
							name: "terminal_tool",
							arguments: {},
						},
						{
							type: "malformed",
							id: "call_2",
							name: "malformed_tool",
							rawArguments: "{bad_json",
							parseError: "Unexpected token in JSON",
						},
					],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "A tool argument was malformed so I synthesized a recovery response.",
				}),
		};

		const loop = new AgentLoop(mockLlm, mockToolRegistry, mockPromptRegistry);
		const userMessage: UserMessage = {
			id: "user-msg-5",
			userId: 123,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "trigger malformed tool",
			timestamp: new Date(),
		};
		const result = await loop.run(userMessage, [], [], mockLogger);

		expect(mockLlm.completeChat).toHaveBeenCalledTimes(2);
		expect(result.finalText).toBe(
			"A tool argument was malformed so I synthesized a recovery response.",
		);
	});
});
