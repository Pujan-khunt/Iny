import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ConversationContextLoader } from "../../../src/core/services/ConversationContextLoader";
import type { DialogueTurnRepositoryPort } from "../../../src/core/ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../../../src/core/ports/LoggerPort";
import type { DialogueTurn } from "../../../src/core/entities/DialogueTurn";
import type {
	AssistantTextMessage,
	AssistantToolCallMessage,
	ToolResultMessage,
	UserMessage,
} from "../../../src/core/entities/Message";

describe("ConversationContextLoader", () => {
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
		role: "assistant",
		content: "First answer",
	};
	const turn1: DialogueTurn = {
		id: 1,
		userId: 1,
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
		role: "assistant",
		content: "Second answer",
	};
	const turn2: DialogueTurn = {
		id: 2,
		userId: 1,
		messages: [userMsg2, asstMsg2],
		startedAt: new Date("2026-09-20T11:00:00Z"),
		completedAt: new Date("2026-09-20T11:00:02Z"),
	};

	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-09-20T11:30:00.000Z"));

		mockTurnRepository = {
			getRecentTurns: vi.fn().mockResolvedValue([turn1, turn2]),
			saveTurn: vi.fn(),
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

	afterEach(() => {
		vi.useRealTimers();
	});

	it("should retrieve turns using default maxTurns and flatten to Message array", async () => {
		const loader = new ConversationContextLoader(mockTurnRepository);
		const messages = await loader.loadContext(1, mockLogger);

		expect(mockTurnRepository.getRecentTurns).toHaveBeenCalledWith(1, 10);
		expect(messages).toEqual([userMsg1, asstMsg1, userMsg2, asstMsg2]);
	});

	it("should respect custom maxTurns in config", async () => {
		const loader = new ConversationContextLoader(mockTurnRepository, {
			maxTurns: 5,
		});
		await loader.loadContext(1, mockLogger);

		expect(mockTurnRepository.getRecentTurns).toHaveBeenCalledWith(1, 5);
	});

	it("should enforce the default 24-hour TTL when ttlMs is omitted", async () => {
		const expiredByOneMsTurn: DialogueTurn = {
			id: 10,
			userId: 1,
			messages: [userMsg1, asstMsg1],
			startedAt: new Date("2026-09-19T11:29:59.000Z"),
			completedAt: new Date("2026-09-19T11:29:59.999Z"),
		};
		const exactCutoffTurn: DialogueTurn = {
			id: 11,
			userId: 1,
			messages: [userMsg2, asstMsg2],
			startedAt: new Date("2026-09-19T11:30:00.000Z"),
			completedAt: new Date("2026-09-19T11:30:00.000Z"),
		};
		vi.mocked(mockTurnRepository.getRecentTurns).mockResolvedValueOnce([
			expiredByOneMsTurn,
			exactCutoffTurn,
		]);

		const loader = new ConversationContextLoader(mockTurnRepository);
		const messages = await loader.loadContext(1, mockLogger);

		expect(messages).toEqual([userMsg2, asstMsg2]);
	});

	it("should filter out turns older than custom ttlMs while keeping turns at the exact cutoff", async () => {
		const exactCutoffTurn: DialogueTurn = {
			id: 10,
			userId: 1,
			messages: [userMsg1, asstMsg1],
			startedAt: new Date("2026-09-20T10:30:00.000Z"),
			completedAt: new Date("2026-09-20T10:30:00.000Z"),
		};
		const expiredByOneMsTurn: DialogueTurn = {
			id: 11,
			userId: 1,
			messages: [userMsg2, asstMsg2],
			startedAt: new Date("2026-09-20T10:29:59.000Z"),
			completedAt: new Date("2026-09-20T10:29:59.999Z"),
		};
		vi.mocked(mockTurnRepository.getRecentTurns).mockResolvedValueOnce([
			expiredByOneMsTurn,
			exactCutoffTurn,
		]);

		// Cutoff = 2026-09-20T11:30:00.000Z - 3600000ms = 2026-09-20T10:30:00.000Z
		const loader = new ConversationContextLoader(mockTurnRepository, {
			ttlMs: 3_600_000,
		});

		const messages = await loader.loadContext(1, mockLogger);
		expect(messages).toEqual([userMsg1, asstMsg1]);
	});

	it("should return empty array and log warning when turnRepository throws", async () => {
		const error = new Error("Database connection failed");
		vi.mocked(mockTurnRepository.getRecentTurns).mockRejectedValueOnce(error);

		const loader = new ConversationContextLoader(mockTurnRepository);
		const messages = await loader.loadContext(1, mockLogger);

		expect(messages).toEqual([]);
		expect(mockLogger.warn).toHaveBeenCalledWith(
			"Failed to load conversation history from database, proceeding with empty context",
			{ error, userId: 1 },
		);
	});

	it("preserves tool-call records while compacting historical tool-result payloads", async () => {
		const userMsg: UserMessage = {
			id: "u-prune-1",
			userId: 1,
			replyTo: "919876543210@s.whatsapp.net",
			role: "user",
			content: "menu",
			timestamp: new Date("2026-09-20T11:00:00Z"),
		};
		const assistantToolCallMsg: AssistantToolCallMessage = {
			role: "assistant",
			toolCalls: [{ id: "call-1", name: "display_mess_card", type: "valid", arguments: {} }],
		};
		const toolResultMsg: ToolResultMessage = {
			role: "tool",
			toolCallId: "call-1",
			content: "🍽️ Lunch Menu (Fri, 30 Oct)",
		};
		const assistantTextMsg: AssistantTextMessage = {
			role: "assistant",
			content: "🍽️ Lunch Menu (Fri, 30 Oct)",
		};
		const turn: DialogueTurn = {
			id: 1,
			userId: 1,
			startedAt: new Date("2026-09-20T11:00:00Z"),
			completedAt: new Date("2026-09-20T11:01:00Z"),
			messages: [userMsg, assistantToolCallMsg, toolResultMsg, assistantTextMsg],
		};

		vi.mocked(mockTurnRepository.getRecentTurns).mockResolvedValue([turn]);
		const loader = new ConversationContextLoader(mockTurnRepository);
		const messages = await loader.loadContext(1, mockLogger);

		expect(messages).toEqual([
			userMsg,
			assistantToolCallMsg,
			{
				...toolResultMsg,
				content: "[Tool output omitted from history]",
			},
			assistantTextMsg,
		]);
	});
});
