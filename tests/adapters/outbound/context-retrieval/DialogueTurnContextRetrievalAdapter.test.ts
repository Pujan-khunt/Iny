import { describe, it, expect, vi, beforeEach } from "vitest";
import { DialogueTurnContextRetrievalAdapter } from "../../../../src/adapters/outbound/context-retrieval/DialogueTurnContextRetrievalAdapter";
import { DialogueTurnRepositoryPort } from "../../../../src/core/ports/DialogueTurnRepositoryPort";
import { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import { DialogueTurn } from "../../../../src/core/entities/DialogueTurn";
import type { UserMessage, AssistantTextMessage } from "../../../../src/core/entities/Message";

describe("DialogueTurnContextRetrievalAdapter", () => {
	let mockTurnRepository: DialogueTurnRepositoryPort;
	let mockLogger: LoggerPort;

	const userMsg1: UserMessage = {
		id: "u1",
		userId: 1,
		replyTo: "919876543210@s.whatsapp.net",
		role: "user",
		content: "First question",
		timestamp: new Date("2026-09-20T10:00:00Z"),
	};
	const asstMsg1: AssistantTextMessage = {
		id: "a1",
		userId: 1,
		role: "assistant",
		content: "First answer",
		timestamp: new Date("2026-09-20T10:00:01Z"),
	};
	const turn1: DialogueTurn = {
		id: "turn-1",
		userId: "user1",
		messages: [userMsg1, asstMsg1],
		startedAt: new Date("2026-09-20T10:00:00Z"),
		completedAt: new Date("2026-09-20T10:00:02Z"),
	};

	const userMsg2: UserMessage = {
		id: "u2",
		userId: 1,
		replyTo: "919876543210@s.whatsapp.net",
		role: "user",
		content: "Second question",
		timestamp: new Date("2026-09-20T11:00:00Z"),
	};
	const asstMsg2: AssistantTextMessage = {
		id: "a2",
		userId: 1,
		role: "assistant",
		content: "Second answer",
		timestamp: new Date("2026-09-20T11:00:01Z"),
	};
	const turn2: DialogueTurn = {
		id: "turn-2",
		userId: "user1",
		messages: [userMsg2, asstMsg2],
		startedAt: new Date("2026-09-20T11:00:00Z"),
		completedAt: new Date("2026-09-20T11:00:02Z"),
	};

	beforeEach(() => {
		mockTurnRepository = {
			getRecentTurns: vi.fn().mockResolvedValue([turn1, turn2]),
			saveTurn: vi.fn(),
			clearHistory: vi.fn(),
		};
		mockLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};
	});

	it("should retrieve turns using default maxTurns and flatten to Message array", async () => {
		const adapter = new DialogueTurnContextRetrievalAdapter(mockTurnRepository, mockLogger);
		const messages = await adapter.retrieveContext("user1");

		expect(mockTurnRepository.getRecentTurns).toHaveBeenCalledWith("user1", 10);
		expect(messages).toEqual([userMsg1, asstMsg1, userMsg2, asstMsg2]);
	});

	it("should respect custom maxTurns in config", async () => {
		const adapter = new DialogueTurnContextRetrievalAdapter(mockTurnRepository, mockLogger, {
			maxTurns: 5,
		});
		await adapter.retrieveContext("user1");

		expect(mockTurnRepository.getRecentTurns).toHaveBeenCalledWith("user1", 5);
	});

	it("should filter out turns exceeding TTL window when ttlMs is provided", async () => {
		vi.useFakeTimers();
		try {
			// Set current time to 2026-09-20T11:30:00Z (30 min after turn2, 90 min after turn1)
			vi.setSystemTime(new Date("2026-09-20T11:30:00Z"));

			// 1 hour TTL (3600000 ms) -> turn1 (90m ago) expired, turn2 (30m ago) valid
			const adapter = new DialogueTurnContextRetrievalAdapter(mockTurnRepository, mockLogger, {
				ttlMs: 3600000,
			});

			const messages = await adapter.retrieveContext("user1");
			expect(messages).toEqual([userMsg2, asstMsg2]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("should return empty array and log warning when turnRepository throws", async () => {
		const error = new Error("Database connection failed");
		vi.mocked(mockTurnRepository.getRecentTurns).mockRejectedValueOnce(error);

		const adapter = new DialogueTurnContextRetrievalAdapter(mockTurnRepository, mockLogger);
		const messages = await adapter.retrieveContext("user1");

		expect(messages).toEqual([]);
		expect(mockLogger.warn).toHaveBeenCalledWith(
			"Failed to load conversation history from database, proceeding with empty context",
			error,
			{ userId: "user1" },
		);
	});

	it("prunes raw ToolResultMessage and AssistantToolCallMessage from completed historical turns", async () => {
		const turn: DialogueTurn = {
			id: "turn-1",
			userId: "user-1",
			startedAt: new Date("2026-10-30T07:00:00Z"),
			completedAt: new Date("2026-10-30T07:01:00Z"),
			messages: [
				{
					id: "u-prune-1",
					userId: 1,
					replyTo: "919876543210@s.whatsapp.net",
					role: "user",
					content: "menu",
					timestamp: new Date("2026-10-30T07:00:00Z"),
				},
				{
					id: "atc-prune-1",
					userId: 1,
					role: "assistant",
					toolCalls: [{ id: "call-1", name: "display_mess_card", type: "valid", arguments: {} }],
					timestamp: new Date("2026-10-30T07:00:10Z"),
				},
				{
					id: "tr-prune-1",
					userId: 1,
					role: "tool",
					toolCallId: "call-1",
					name: "display_mess_card",
					content: "🍽️ Lunch Menu (Fri, 30 Oct)",
					timestamp: new Date("2026-10-30T07:00:20Z"),
				},
				{
					id: "at-prune-1",
					userId: 1,
					role: "assistant",
					content: "🍽️ Lunch Menu (Fri, 30 Oct)",
					timestamp: new Date("2026-10-30T07:01:00Z"),
				},
			],
		};

		vi.mocked(mockTurnRepository.getRecentTurns).mockResolvedValue([turn]);
		const adapter = new DialogueTurnContextRetrievalAdapter(mockTurnRepository, mockLogger);
		const messages = await adapter.retrieveContext("user-1");

		expect(messages).toHaveLength(2);
		expect(messages[0].role).toBe("user");
		expect(messages[1].role).toBe("assistant");
		expect(messages[1]).toHaveProperty("content", "🍽️ Lunch Menu (Fri, 30 Oct)");
	});
});
