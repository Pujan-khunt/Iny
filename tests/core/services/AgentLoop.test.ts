import { describe, it, expect, vi, beforeEach } from "vitest";
import { AgentLoop, AgentLoopConfig } from "../../../src/core/services/AgentLoop";
import type { ChatLLMPort } from "../../../src/core/ports/ChatLLMPort";
import type { PromptRegistryPort } from "../../../src/core/ports/PromptRegistryPort";
import { ToolRegistryPort, ToolDefinition } from "../../../src/core/ports/ToolRegistryPort";
import { LoggerPort } from "../../../src/core/ports/LoggerPort";
import { UserMessage } from "../../../src/core/entities/Message";
import {
	ValidToolCallRequest,
	MalformedToolCallRequest,
} from "../../../src/core/entities/ToolCallRequest";

describe("AgentLoop", () => {
	let mockLLM: ChatLLMPort;
	let mockPromptRegistry: PromptRegistryPort;
	let mockRegistry: ToolRegistryPort & {
		getToolDefinitions: ReturnType<typeof vi.fn>;
		executeTool: ReturnType<typeof vi.fn>;
	};
	let mockLogger: LoggerPort;

	const defaultSystemPrompt = "You are a helpful assistant.";
	const defaultTools: ToolDefinition[] = [
		{
			name: "calculator",
			description: "Calculates mathematical expressions",
			schema: { type: "object" },
		},
	];

	const createMockLogger = (): LoggerPort => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn(),
	});

	const createAgentLoop = (configOverrides?: AgentLoopConfig): AgentLoop => {
		return new AgentLoop(mockLLM, mockRegistry, mockPromptRegistry, configOverrides);
	};

	const sampleUserMessage: UserMessage = {
		id: "user-msg-1",
		userId: 123,
		replyTo: "919876543210@s.whatsapp.net",
		role: "user",
		content: "Calculate 2+2",
		timestamp: new Date("2026-09-23T12:00:00Z"),
	};

	beforeEach(() => {
		mockLLM = {
			completeChat: vi.fn(),
		};
		mockPromptRegistry = {
			getPrompt: vi.fn().mockResolvedValue({
				id: 1,
				promptText: defaultSystemPrompt,
				version: 1,
				sha256: "sha-agent-system",
			}),
		};
		mockRegistry = {
			getToolDefinitions: vi.fn().mockReturnValue(defaultTools),
			executeTool: vi.fn().mockResolvedValue({ content: "", isTerminal: false }),
		};
		mockLogger = createMockLogger();
	});

	it("throws an error if fetched system prompt is empty or whitespace", async () => {
		vi.mocked(mockPromptRegistry.getPrompt).mockResolvedValueOnce({
			id: 1,
			promptText: "",
			version: 1,
			sha256: "sha-empty",
		});
		const emptyLoop = createAgentLoop();
		await expect(emptyLoop.run(sampleUserMessage, [], defaultTools, mockLogger)).rejects.toThrow(
			"AgentLoop requires a non-empty systemPrompt",
		);

		vi.mocked(mockPromptRegistry.getPrompt).mockResolvedValueOnce({
			id: 1,
			promptText: "   ",
			version: 1,
			sha256: "sha-ws",
		});
		const wsLoop = createAgentLoop();
		await expect(wsLoop.run(sampleUserMessage, [], defaultTools, mockLogger)).rejects.toThrow(
			"AgentLoop requires a non-empty systemPrompt",
		);
	});

	it("should immediately return final text response when LLM responds with text", async () => {
		vi.mocked(mockLLM.completeChat).mockResolvedValueOnce({
			type: "text",
			content: "The answer is 4.",
			reasoning: "Simple math question.",
		});

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(result.finalText).toBe("The answer is 4.");
		expect(result.reasoning).toEqual(["Simple math question."]);
		expect(result.sessionMessages).toHaveLength(2);
		expect(result.sessionMessages[0]).toEqual(sampleUserMessage);
		expect(result.sessionMessages[1]).toMatchObject({
			role: "assistant",
			content: "The answer is 4.",
			reasoning: "Simple math question.",
			userId: 123,
		});
		expect(mockRegistry.executeTool).not.toHaveBeenCalled();
	});

	it("should use fallback message when text response is empty or whitespace", async () => {
		vi.mocked(mockLLM.completeChat).mockResolvedValueOnce({
			type: "text",
			content: "   ",
		});

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(result.finalText).toBe("I apologize, but I was unable to formulate a response.");
		expect(result.sessionMessages[1]).toMatchObject({
			role: "assistant",
			content: "I apologize, but I was unable to formulate a response.",
		});
	});

	it("should execute tool and feed result back to LLM before delivering final response", async () => {
		const validCall: ValidToolCallRequest = {
			type: "valid",
			id: "call-1",
			name: "calculator",
			arguments: { expr: "2+2" },
		};

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [validCall],
				reasoning: "Let me calculate that.",
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "Result is 4.",
			});

		vi.mocked(mockRegistry.executeTool).mockResolvedValueOnce({ content: "4", isTerminal: false });

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(mockRegistry.executeTool).toHaveBeenCalledWith(
			"calculator",
			{ expr: "2+2" },
			{
				userId: 123,
			},
		);
		expect(mockLLM.completeChat).toHaveBeenCalledTimes(2);

		expect(result.finalText).toBe("Result is 4.");
		expect(result.reasoning).toEqual(["Let me calculate that."]);
		expect(result.sessionMessages).toHaveLength(4);

		// Turn structure verification
		expect(result.sessionMessages[0]).toEqual(sampleUserMessage);
		expect(result.sessionMessages[1]).toMatchObject({
			role: "assistant",
			reasoning: "Let me calculate that.",
			toolCalls: [validCall],
		});
		expect(result.sessionMessages[2]).toMatchObject({
			role: "tool",
			toolCallId: "call-1",
			name: "calculator",
			content: "4",
		});
		expect(result.sessionMessages[3]).toMatchObject({
			role: "assistant",
			content: "Result is 4.",
		});
	});

	it("passes caller userId in ToolExecutionContext to registry.executeTool", async () => {
		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [
					{
						type: "valid",
						id: "call-context-1",
						name: "calculator",
						arguments: { expr: "1+1" },
					},
				],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "2",
			});

		vi.mocked(mockRegistry.executeTool).mockResolvedValueOnce({ content: "2", isTerminal: false });

		const loop = createAgentLoop();
		await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(mockRegistry.executeTool).toHaveBeenCalledWith(
			"calculator",
			{ expr: "1+1" },
			{ userId: 123 },
		);
	});

	it("should accumulate all intermediate reasoning across multiple tool call iterations in reasoning array", async () => {
		const call1: ValidToolCallRequest = {
			type: "valid",
			id: "call-1",
			name: "calculator",
			arguments: { expr: "2+2" },
		};
		const call2: ValidToolCallRequest = {
			type: "valid",
			id: "call-2",
			name: "calculator",
			arguments: { expr: "4*2" },
		};

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [call1],
				content: "Calculating 2+2 first.",
				reasoning: "Thought 1: evaluate inner addition",
			})
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [call2],
				content: "Now calculating 4*2.",
				reasoning: "Thought 2: evaluate multiplication",
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "The final result is 8.",
				reasoning: "Thought 3: formulate final answer",
			});

		vi.mocked(mockRegistry.executeTool)
			.mockResolvedValueOnce({ content: "4", isTerminal: false })
			.mockResolvedValueOnce({ content: "8", isTerminal: false });

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(result.finalText).toBe("The final result is 8.");
		expect(result.reasoning).toEqual([
			"Thought 1: evaluate inner addition",
			"Thought 2: evaluate multiplication",
			"Thought 3: formulate final answer",
		]);

		// Verify content was preserved on assistant tool call messages
		expect(result.sessionMessages[1]).toMatchObject({
			role: "assistant",
			content: "Calculating 2+2 first.",
			reasoning: "Thought 1: evaluate inner addition",
		});
		expect(result.sessionMessages[3]).toMatchObject({
			role: "assistant",
			content: "Now calculating 4*2.",
			reasoning: "Thought 2: evaluate multiplication",
		});
	});

	it("should execute multiple tool calls concurrently via Promise.all", async () => {
		const call1: ValidToolCallRequest = {
			type: "valid",
			id: "call-1",
			name: "calculator",
			arguments: { expr: "1+1" },
		};
		const call2: ValidToolCallRequest = {
			type: "valid",
			id: "call-2",
			name: "calculator",
			arguments: { expr: "2+2" },
		};

		const callOrder: string[] = [];
		vi.mocked(mockRegistry.executeTool).mockImplementation(async (_name, args) => {
			callOrder.push(`start:${args.expr}`);
			await new Promise((resolve) => setTimeout(resolve, 10));
			callOrder.push(`end:${args.expr}`);
			return { content: `result:${args.expr}`, isTerminal: false };
		});

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [call1, call2],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "Both calculations complete.",
			});

		const loop = createAgentLoop();
		await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(callOrder[0]).toBe("start:1+1");
		expect(callOrder[1]).toBe("start:2+2");
		expect(mockLLM.completeChat).toHaveBeenCalledTimes(2);

		const secondCallMessages = vi.mocked(mockLLM.completeChat).mock.calls[1][0].messages;
		expect(secondCallMessages).toHaveLength(4);
		expect(secondCallMessages[2]).toMatchObject({
			role: "tool",
			toolCallId: "call-1",
			content: "result:1+1",
		});
		expect(secondCallMessages[3]).toMatchObject({
			role: "tool",
			toolCallId: "call-2",
			content: "result:2+2",
		});
	});

	it("should handle malformed tool calls without calling tool registry", async () => {
		const malformedCall: MalformedToolCallRequest = {
			type: "malformed",
			id: "call-malformed",
			name: "calculator",
			rawArguments: '{"expr": 2+',
			parseError: "Unexpected end of JSON",
		};

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [malformedCall],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "I had a syntax error in tool parameters.",
			});

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(mockRegistry.executeTool).not.toHaveBeenCalled();
		expect(mockLogger.warn).toHaveBeenCalledWith("Tool call arguments were malformed", {
			toolName: "calculator",
			parseError: "Unexpected end of JSON",
		});

		expect(result.sessionMessages[2]).toMatchObject({
			role: "tool",
			toolCallId: "call-malformed",
			name: "calculator",
			content:
				"Error executing tool 'calculator': Failed to parse tool arguments: Unexpected end of JSON",
		});
		expect(result.finalText).toBe("I had a syntax error in tool parameters.");
	});

	it("should catch tool execution errors, log warning, and feed error message to model", async () => {
		const validCall: ValidToolCallRequest = {
			type: "valid",
			id: "call-error",
			name: "calculator",
			arguments: { expr: "1/0" },
		};

		const toolError = new Error("Division by zero error");
		vi.mocked(mockRegistry.executeTool).mockRejectedValueOnce(toolError);

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [validCall],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "Division by zero is undefined.",
			});

		const loop = createAgentLoop();
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(mockLogger.warn).toHaveBeenCalledWith("Tool execution failed", {
			error: toolError,
			toolName: "calculator",
		});
		expect(result.sessionMessages[2]).toMatchObject({
			role: "tool",
			toolCallId: "call-error",
			name: "calculator",
			content: "Error executing tool 'calculator': Division by zero error",
		});
		expect(result.finalText).toBe("Division by zero is undefined.");
	});

	it("should trigger circuit breaker when max iterations is reached by omitting tools", async () => {
		const loopCall: ValidToolCallRequest = {
			type: "valid",
			id: "call-loop",
			name: "calculator",
			arguments: {},
		};

		vi.mocked(mockRegistry.executeTool).mockResolvedValue({ content: "ok", isTerminal: false });

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [loopCall],
			})
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [loopCall],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "Forced synthesis final answer.",
				reasoning: "Max iterations reached.",
			});

		const loop = createAgentLoop({ maxToolIterations: 2 });
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(mockLLM.completeChat).toHaveBeenCalledTimes(3);
		expect(vi.mocked(mockLLM.completeChat).mock.calls[2][0].tools).toEqual([]);
		expect(mockLogger.warn).toHaveBeenCalledWith("Max tool iterations reached, forcing synthesis", {
			maxIterations: 2,
		});
		expect(result.finalText).toBe("Forced synthesis final answer.");
		expect(result.reasoning).toEqual(["Max iterations reached."]);
	});

	it("should provide fallback text when forced synthesis returns empty string", async () => {
		const loopCall: ValidToolCallRequest = {
			type: "valid",
			id: "call-loop",
			name: "calculator",
			arguments: {},
		};

		vi.mocked(mockRegistry.executeTool).mockResolvedValue({ content: "ok", isTerminal: false });

		vi.mocked(mockLLM.completeChat)
			.mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [loopCall],
			})
			.mockResolvedValueOnce({
				type: "text",
				content: "   ",
			});

		const loop = createAgentLoop({ maxToolIterations: 1 });
		const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

		expect(result.finalText).toBe(
			"I've reached the maximum number of tool iterations and was unable to complete your request.",
		);
	});

	describe("Early Termination (All-or-Nothing)", () => {
		it("should terminate immediately when single terminal tool succeeds", async () => {
			const validCall: ValidToolCallRequest = {
				type: "valid",
				id: "call-term-1",
				name: "display_mess_card",
				arguments: {},
			};

			vi.mocked(mockLLM.completeChat).mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [validCall],
			});

			vi.mocked(mockRegistry.executeTool).mockResolvedValueOnce({
				content: "*LUNCH MENU*",
				isTerminal: true,
			});

			const loop = createAgentLoop();
			const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(1);
			expect(result.finalText).toBe("*LUNCH MENU*");
			expect(result.sessionMessages).toHaveLength(4);
			expect(result.sessionMessages[3]).toMatchObject({
				role: "assistant",
				content: "*LUNCH MENU*",
			});
		});

		it("should terminate immediately and join outputs when multiple terminal tools succeed", async () => {
			const call1: ValidToolCallRequest = {
				type: "valid",
				id: "call-1",
				name: "card_1",
				arguments: {},
			};
			const call2: ValidToolCallRequest = {
				type: "valid",
				id: "call-2",
				name: "card_2",
				arguments: {},
			};

			vi.mocked(mockLLM.completeChat).mockResolvedValueOnce({
				type: "tool_calls",
				toolCalls: [call1, call2],
			});

			vi.mocked(mockRegistry.executeTool)
				.mockResolvedValueOnce({ content: "Card A", isTerminal: true })
				.mockResolvedValueOnce({ content: "Card B", isTerminal: true });

			const loop = createAgentLoop();
			const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(1);
			expect(result.finalText).toBe("Card A\n\n---\n\nCard B");
		});

		it("should suppress short-circuit and proceed to turn 2 on mixed terminal and non-terminal tools", async () => {
			const termCall: ValidToolCallRequest = {
				type: "valid",
				id: "call-term",
				name: "card_tool",
				arguments: {},
			};
			const nonTermCall: ValidToolCallRequest = {
				type: "valid",
				id: "call-non-term",
				name: "query_tool",
				arguments: {},
			};

			vi.mocked(mockLLM.completeChat)
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [termCall, nonTermCall],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "Synthesized multi-tool answer.",
				});

			vi.mocked(mockRegistry.executeTool)
				.mockResolvedValueOnce({ content: "Card A", isTerminal: true })
				.mockResolvedValueOnce({ content: '{"fact": 123}', isTerminal: false });

			const loop = createAgentLoop();
			const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(2);
			expect(result.finalText).toBe("Synthesized multi-tool answer.");
		});

		it("should suppress short-circuit when a terminal tool succeeds but another tool has malformed arguments", async () => {
			const termCall: ValidToolCallRequest = {
				type: "valid",
				id: "call-term",
				name: "card_tool",
				arguments: {},
			};
			const malformedCall: MalformedToolCallRequest = {
				type: "malformed",
				id: "call-malformed",
				name: "query_tool",
				rawArguments: "{bad json",
				parseError: "Unexpected end of JSON",
			};

			vi.mocked(mockLLM.completeChat)
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [termCall, malformedCall],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "Handled malformed error with terminal tool.",
				});

			vi.mocked(mockRegistry.executeTool).mockResolvedValueOnce({
				content: "Card A",
				isTerminal: true,
			});

			const loop = createAgentLoop();
			const result = await loop.run(sampleUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(2);
			expect(result.finalText).toBe("Handled malformed error with terminal tool.");
		});
	});

	describe("Temporal Grounding Injection", () => {
		it("should inject user message timestamp formatted in IST into system prompt for completeChat", async () => {
			const customTimestamp = new Date("2026-10-09T14:30:00Z");
			const testUserMessage: UserMessage = {
				id: "msg-time-1",
				userId: 123,
				replyTo: "919876543210@s.whatsapp.net",
				role: "user",
				content: "What meal is next?",
				timestamp: customTimestamp,
			};

			const expectedISTString = customTimestamp.toLocaleString("en-IN", {
				timeZone: "Asia/Kolkata",
				dateStyle: "full",
				timeStyle: "medium",
			});

			vi.mocked(mockPromptRegistry.getPrompt).mockResolvedValueOnce({
				id: 1,
				promptText: "System instructions.",
				version: 1,
				sha256: "sha-1",
			});
			vi.mocked(mockLLM.completeChat).mockResolvedValueOnce({
				type: "text",
				content: "Lunch is next.",
			});

			const loop = createAgentLoop();
			await loop.run(testUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(1);
			const passedSystemPrompt = vi.mocked(mockLLM.completeChat).mock.calls[0][0].systemPrompt;
			expect(passedSystemPrompt).toContain(`[Current Time (IST): ${expectedISTString}]`);
			expect(passedSystemPrompt).toBe(
				`System instructions.\n\n[Current Time (IST): ${expectedISTString}]`,
			);
		});

		it("should pass formatted IST temporal grounding during circuit breaker forced synthesis", async () => {
			const customTimestamp = new Date("2026-10-09T14:30:00Z");
			const testUserMessage: UserMessage = {
				id: "msg-cb-1",
				userId: 123,
				replyTo: "919876543210@s.whatsapp.net",
				role: "user",
				content: "Infinite loop prompt",
				timestamp: customTimestamp,
			};

			const expectedISTString = customTimestamp.toLocaleString("en-IN", {
				timeZone: "Asia/Kolkata",
				dateStyle: "full",
				timeStyle: "medium",
			});

			const loopCall: ValidToolCallRequest = {
				type: "valid",
				id: "call-loop",
				name: "calculator",
				arguments: {},
			};

			vi.mocked(mockRegistry.executeTool).mockResolvedValue({ content: "ok", isTerminal: false });

			vi.mocked(mockPromptRegistry.getPrompt).mockResolvedValueOnce({
				id: 1,
				promptText: "Base prompt.",
				version: 1,
				sha256: "sha-2",
			});
			vi.mocked(mockLLM.completeChat)
				.mockResolvedValueOnce({
					type: "tool_calls",
					toolCalls: [loopCall],
				})
				.mockResolvedValueOnce({
					type: "text",
					content: "Forced synthesis answer.",
				});

			const loop = createAgentLoop({ maxToolIterations: 1 });
			await loop.run(testUserMessage, [], defaultTools, mockLogger);

			expect(mockLLM.completeChat).toHaveBeenCalledTimes(2);
			expect(vi.mocked(mockLLM.completeChat).mock.calls[0][0].systemPrompt).toBe(
				`Base prompt.\n\n[Current Time (IST): ${expectedISTString}]`,
			);
			expect(vi.mocked(mockLLM.completeChat).mock.calls[1][0].systemPrompt).toBe(
				`Base prompt.\n\n[Current Time (IST): ${expectedISTString}]`,
			);
		});
	});
});
