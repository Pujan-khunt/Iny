import { describe, it, expect, vi, beforeEach } from "vitest";
import { HandleIncomingUserMessage } from "../../../src/core/use-cases/HandleIncomingUserMessage";
import type { MessageSenderPort } from "../../../src/core/ports/MessageSenderPort";
import type { MessageFeedbackPort } from "../../../src/core/ports/MessageFeedbackPort";
import type { DialogueTurnRepositoryPort } from "../../../src/core/ports/DialogueTurnRepositoryPort";
import type { ConversationContextLoader } from "../../../src/core/services/ConversationContextLoader";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";
import type { AgentLoop } from "../../../src/core/services/AgentLoop";
import type {
	UserMessage,
	AssistantTextMessage,
	Message,
} from "../../../src/core/entities/Message";
import {
	LLMAuthenticationError,
	LLMInsufficientBalanceError,
	LLMRateLimitError,
	LLMServerOverloadedError,
	LLMError,
} from "../../../src/core/errors/LLMErrors";

describe("HandleIncomingUserMessage", () => {
	let mockSender: MessageSenderPort;
	let mockFeedback: MessageFeedbackPort;
	let mockDialogueTurnRepository: DialogueTurnRepositoryPort;
	let mockContextLoader: ConversationContextLoader;
	let mockAgentLoop: AgentLoop;
	let mockLogger: LoggerPort;
	let mockChildLogger: LoggerPort;

	const sampleUserMessage: UserMessage = {
		id: "msg-1",
		userId: 42,
		replyTo: "919876543210@s.whatsapp.net",
		role: "user",
		content: "Hello Iny",
		timestamp: new Date("2026-09-23T10:00:00Z"),
	};

	const sampleAssistantMessage: AssistantTextMessage = {
		role: "assistant",
		content: "Hello! How can I help you today?",
		reasoning: "Friendly greeting",
	};

	const createMockLogger = (): LoggerPort => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn(),
	});

	const createUseCase = (): HandleIncomingUserMessage => {
		return new HandleIncomingUserMessage(
			mockSender,
			mockFeedback,
			mockDialogueTurnRepository,
			mockContextLoader,
			mockAgentLoop,
			mockLogger,
		);
	};

	beforeEach(() => {
		mockSender = { sendMessage: vi.fn().mockResolvedValue(undefined) };
		mockFeedback = {
			sendReadReceipt: vi.fn().mockResolvedValue(undefined),
			sendTypingIndicator: vi.fn().mockResolvedValue(undefined),
			sendReaction: vi.fn().mockResolvedValue(undefined),
			clearReaction: vi.fn().mockResolvedValue(undefined),
		};
		mockDialogueTurnRepository = {
			getRecentTurns: vi.fn().mockResolvedValue([]),
			saveTurn: vi.fn().mockResolvedValue(undefined),
		};
		mockContextLoader = {
			loadContext: vi.fn().mockResolvedValue([]),
		} as unknown as ConversationContextLoader;
		mockAgentLoop = {
			run: vi.fn().mockResolvedValue({
				finalText: sampleAssistantMessage.content,
				sessionMessages: [sampleUserMessage, sampleAssistantMessage],
			}),
		} as unknown as AgentLoop;
		mockChildLogger = createMockLogger();
		mockLogger = createMockLogger();
		vi.mocked(mockLogger.child).mockReturnValue(mockChildLogger);
	});

	describe("Happy path (Feedback -> Context -> Reasoning -> Delivery -> Persistence)", () => {
		it("coordinates all phases, dispatches feedback, and persists the completed dialogue turn", async () => {
			const historicalMessages: Message[] = [
				{
					id: "m-old-1",
					userId: 42,
					replyTo: "919876543210@s.whatsapp.net",
					role: "user",
					content: "Prior question",
					timestamp: new Date(),
				},
				{
					role: "assistant",
					content: "Prior answer",
				},
			];
			vi.mocked(mockContextLoader.loadContext).mockResolvedValueOnce(historicalMessages);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockLogger.child).toHaveBeenCalledWith({
				userId: 42,
				messageId: "msg-1",
			});

			// Initial interactive feedback
			expect(mockFeedback.sendReadReceipt).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"msg-1",
			);
			expect(mockFeedback.sendTypingIndicator).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"typing",
			);
			expect(mockFeedback.sendReaction).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"msg-1",
				"👀",
			);

			// Context retrieval & reasoning
			expect(mockContextLoader.loadContext).toHaveBeenCalledWith(42, mockChildLogger);
			expect(mockAgentLoop.run).toHaveBeenCalledWith(
				sampleUserMessage,
				historicalMessages,
				mockChildLogger,
			);

			// Delivery & final feedback cleanup
			expect(mockSender.sendMessage).toHaveBeenCalledTimes(1);
			expect(mockSender.sendMessage).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"Hello! How can I help you today?",
			);
			expect(mockFeedback.sendTypingIndicator).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"paused",
			);
			expect(mockFeedback.clearReaction).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"msg-1",
			);

			// Turn persistence
			expect(mockDialogueTurnRepository.saveTurn).toHaveBeenCalledTimes(1);
			const savedTurn = vi.mocked(mockDialogueTurnRepository.saveTurn).mock.calls[0][0];
			expect(savedTurn.userId).toBe(42);
			expect(savedTurn.messages).toEqual([sampleUserMessage, sampleAssistantMessage]);
			expect(savedTurn.startedAt).toBeInstanceOf(Date);
			expect(savedTurn.completedAt).toBeInstanceOf(Date);
		});

		it("captures completedAt when sendMessage completes before awaiting final feedback", async () => {
			vi.useFakeTimers();
			try {
				const startTime = new Date("2026-09-29T10:00:00.000Z");
				const deliveryTime = new Date("2026-09-29T10:00:02.000Z");
				const cleanupTime = new Date("2026-09-29T10:00:04.000Z");
				vi.setSystemTime(startTime);

				vi.mocked(mockSender.sendMessage).mockImplementationOnce(async () => {
					vi.setSystemTime(deliveryTime);
				});
				vi.mocked(mockFeedback.clearReaction).mockImplementationOnce(async () => {
					vi.setSystemTime(cleanupTime);
				});

				const useCase = createUseCase();
				await useCase.execute(sampleUserMessage);

				const savedTurn = vi.mocked(mockDialogueTurnRepository.saveTurn).mock.calls[0][0];
				expect(savedTurn.startedAt).toEqual(startTime);
				expect(savedTurn.completedAt).toEqual(deliveryTime);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("Reasoning error handling", () => {
		it("logs error without status/code when a non-LLMError is thrown and sends generic fallback", async () => {
			const unexpectedError = new Error("Unexpected prompt parse failure");
			vi.mocked(mockAgentLoop.run).mockRejectedValueOnce(unexpectedError);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockChildLogger.error).toHaveBeenCalledWith("Failed during reasoning loop", {
				error: unexpectedError,
			});
			expect(mockSender.sendMessage).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"An error occurred during processing.",
			);
			expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
		});

		it("logs error with LLM status/code on generic LLMError and sends generic fallback", async () => {
			const reasoningError = new LLMError("Service unavailable", {
				status: 500,
				code: "internal_error",
			});
			vi.mocked(mockAgentLoop.run).mockRejectedValueOnce(reasoningError);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockChildLogger.error).toHaveBeenCalledWith("Failed during reasoning loop", {
				error: reasoningError,
				status: 500,
				code: "internal_error",
			});
			expect(mockSender.sendMessage).toHaveBeenCalledTimes(1);
			expect(mockSender.sendMessage).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"An error occurred during processing.",
			);
			expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
		});

		const fatalCases = [
			{
				label: "LLMAuthenticationError",
				error: new LLMAuthenticationError("Invalid API key", {
					status: 401,
					code: "invalid_api_key",
				}),
				status: 401,
				code: "invalid_api_key",
			},
			{
				label: "LLMInsufficientBalanceError",
				error: new LLMInsufficientBalanceError("Quota exceeded", {
					status: 402,
					code: "insufficient_balance",
				}),
				status: 402,
				code: "insufficient_balance",
			},
		];

		it.each(fatalCases)(
			"logs fatal error on $label and sends generic fallback",
			async ({ error, status, code }) => {
				vi.mocked(mockAgentLoop.run).mockRejectedValueOnce(error);

				const useCase = createUseCase();
				await useCase.execute(sampleUserMessage);

				expect(mockChildLogger.fatal).toHaveBeenCalledWith(
					"Unrecoverable LLM account or authentication failure",
					{ error, status, code },
				);
				expect(mockSender.sendMessage).toHaveBeenCalledWith(
					"919876543210@s.whatsapp.net",
					"An error occurred during processing.",
				);
				expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
			},
		);

		const transientTrafficCases = [
			{
				label: "LLMRateLimitError",
				error: new LLMRateLimitError("Too many requests", { status: 429 }),
			},
			{
				label: "LLMServerOverloadedError",
				error: new LLMServerOverloadedError("Server overloaded", { status: 503 }),
			},
		];

		it.each(transientTrafficCases)(
			"clears feedback and informs user of heavy traffic on $label",
			async ({ error }) => {
				vi.mocked(mockAgentLoop.run).mockRejectedValueOnce(error);

				const useCase = createUseCase();
				await useCase.execute(sampleUserMessage);

				expect(mockFeedback.sendTypingIndicator).toHaveBeenCalledWith(
					"919876543210@s.whatsapp.net",
					"paused",
				);
				expect(mockFeedback.clearReaction).toHaveBeenCalledWith(
					"919876543210@s.whatsapp.net",
					"msg-1",
				);
				expect(mockSender.sendMessage).toHaveBeenCalledWith(
					"919876543210@s.whatsapp.net",
					"Iny is experiencing heavy traffic right now. Please try again in a moment.",
				);
				expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
			},
		);

		it("propagates transport error if sending fallback message also fails", async () => {
			vi.mocked(mockAgentLoop.run).mockRejectedValueOnce(new Error("Reasoning crashed"));
			vi.mocked(mockSender.sendMessage).mockRejectedValueOnce(new Error("Transport disconnected"));

			const useCase = createUseCase();
			await expect(useCase.execute(sampleUserMessage)).rejects.toThrow("Transport disconnected");

			expect(mockChildLogger.error).toHaveBeenCalledWith(
				"Failed to send error notification to user",
				{
					error: expect.any(Error),
				},
			);
			expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
		});
	});

	describe("Delivery & persistence error handling", () => {
		it("cleans up feedback, logs, and propagates transport error without saving turn", async () => {
			const transportError = new Error("WhatsApp socket closed");
			vi.mocked(mockSender.sendMessage).mockRejectedValueOnce(transportError);

			const useCase = createUseCase();
			await expect(useCase.execute(sampleUserMessage)).rejects.toThrow(transportError);

			expect(mockSender.sendMessage).toHaveBeenCalledTimes(1);
			expect(mockChildLogger.error).toHaveBeenCalledWith(
				"Failed to deliver message to user via transport",
				{ error: transportError },
			);
			expect(mockDialogueTurnRepository.saveTurn).not.toHaveBeenCalled();
			expect(mockFeedback.sendTypingIndicator).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"paused",
			);
			expect(mockFeedback.clearReaction).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"msg-1",
			);
		});

		it("logs persistence error without sending duplicate message to user", async () => {
			const dbError = new Error("Database write constraint failed");
			vi.mocked(mockDialogueTurnRepository.saveTurn).mockRejectedValueOnce(dbError);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockSender.sendMessage).toHaveBeenCalledTimes(1);
			expect(mockChildLogger.error).toHaveBeenCalledWith("Failed to persist dialogue turn", {
				error: dbError,
			});
		});
	});

	describe("Auxiliary interactive feedback resilience", () => {
		it("warns and continues when multiple initial feedback operations fail concurrently", async () => {
			const receiptError = new Error("Receipt failure");
			const reactionError = new Error("Reaction failure");
			vi.mocked(mockFeedback.sendReadReceipt).mockRejectedValueOnce(receiptError);
			vi.mocked(mockFeedback.sendReaction).mockRejectedValueOnce(reactionError);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockFeedback.sendTypingIndicator).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"typing",
			);
			expect(mockSender.sendMessage).toHaveBeenCalledWith(
				"919876543210@s.whatsapp.net",
				"Hello! How can I help you today?",
			);
			expect(mockChildLogger.warn).toHaveBeenCalledWith(
				"Auxiliary initial message feedback failed",
				{ error: receiptError },
			);
			expect(mockChildLogger.warn).toHaveBeenCalledWith(
				"Auxiliary initial message feedback failed",
				{ error: reactionError },
			);
		});

		it("warns and continues when final feedback cleanup fails", async () => {
			const cleanupError = new Error("Network blip on cleanup");
			vi.mocked(mockFeedback.clearReaction).mockRejectedValueOnce(cleanupError);

			const useCase = createUseCase();
			await useCase.execute(sampleUserMessage);

			expect(mockSender.sendMessage).toHaveBeenCalled();
			expect(mockChildLogger.warn).toHaveBeenCalledWith("Auxiliary final message feedback failed", {
				error: cleanupError,
			});
		});
	});
});
