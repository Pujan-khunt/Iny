import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { PostgresDialogueTurnRepository } from "../../../../src/adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import { dialogueTurns } from "../../../../src/adapters/outbound/dialogue-turn-repository/postgres/schema";
import type { NewDialogueTurn } from "../../../../src/core/entities/DialogueTurn";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import { createPostgresTestDb } from "../../../helpers/postgresTestDb";

describe("PostgresDialogueTurnRepository", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	let repository: PostgresDialogueTurnRepository;
	const mockLogger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn().mockReturnThis(),
	};

	beforeEach(async () => {
		vi.clearAllMocks();
		await sqlClient`TRUNCATE TABLE dialogue_turns RESTART IDENTITY CASCADE`;
		repository = new PostgresDialogueTurnRepository(db, mockLogger);
	});

	afterAll(async () => {
		await close();
	});

	const createSampleTurn = (label: string, userId: number, dateStr: string): NewDialogueTurn => ({
		userId,
		startedAt: new Date(dateStr),
		completedAt: new Date(new Date(dateStr).getTime() + 1500),
		messages: [
			{
				id: `${label}-m1`,
				userId,
				replyTo: "919876543210@s.whatsapp.net",
				role: "user",
				content: `Query ${label}`,
				timestamp: new Date(dateStr),
			},
			{
				role: "assistant",
				content: `Answer ${label}`,
			},
		],
	});

	it("saves turns and retrieves the most recent turns in chronological order (oldest to newest)", async () => {
		await repository.saveTurn(createSampleTurn("turn-1", 1, "2026-09-29T10:00:00Z"));
		await repository.saveTurn(createSampleTurn("turn-2", 1, "2026-09-29T10:05:00Z"));
		await repository.saveTurn(createSampleTurn("turn-3", 1, "2026-09-29T10:10:00Z"));

		const recent = await repository.getRecentTurns(1, 2);
		expect(recent).toHaveLength(2);
		expect(recent[0].id).toBe(2);
		expect(recent[1].id).toBe(3);
		expect(mockLogger.debug).toHaveBeenCalledWith(
			"Saved dialogue turn to PostgreSQL",
			expect.objectContaining({ turnId: expect.any(Number), userId: 1 }),
		);
	});

	it("orders turns deterministically by id when completedAt timestamps are identical", async () => {
		const sameTimestamp = "2026-09-29T10:00:00.000Z";
		await repository.saveTurn(createSampleTurn("first", 1, sameTimestamp));
		await repository.saveTurn(createSampleTurn("second", 1, sameTimestamp));
		await repository.saveTurn(createSampleTurn("third", 1, sameTimestamp));

		const latestTwo = await repository.getRecentTurns(1, 2);
		expect(latestTwo.map((t) => t.id)).toEqual([2, 3]);
	});

	it("returns an empty array when maxTurns is 0 or negative", async () => {
		await repository.saveTurn(createSampleTurn("turn-1", 1, "2026-09-29T10:00:00Z"));

		expect(await repository.getRecentTurns(1, 0)).toEqual([]);
		expect(await repository.getRecentTurns(1, -5)).toEqual([]);
	});

	it("isolates dialogue turns between different users", async () => {
		await repository.saveTurn(createSampleTurn("turn-a", 10, "2026-09-29T10:00:00Z"));
		await repository.saveTurn(createSampleTurn("turn-b", 20, "2026-09-29T10:05:00Z"));

		const userATurns = await repository.getRecentTurns(10, 10);
		expect(userATurns).toHaveLength(1);
		expect(userATurns[0].userId).toBe(10);

		const userBTurns = await repository.getRecentTurns(20, 10);
		expect(userBTurns).toHaveLength(1);
		expect(userBTurns[0].userId).toBe(20);
	});

	it("rejects invalid turns before writing to the database", async () => {
		const badTurn: NewDialogueTurn = {
			userId: 1,
			startedAt: new Date(),
			completedAt: new Date(),
			messages: [
				{
					role: "assistant",
					content: "orphaned",
				},
			],
		};

		await expect(repository.saveTurn(badTurn)).rejects.toThrow("Invalid turn");
	});

	it("saves relational metadata columns, preserves tool calls, and revives Date timestamps", async () => {
		const messageTimestamp = new Date("2026-09-29T11:00:00Z");
		const turnWithTools: NewDialogueTurn = {
			userId: 42,
			startedAt: messageTimestamp,
			completedAt: new Date("2026-09-29T11:00:05Z"),
			messages: [
				{
					id: "m1",
					userId: 42,
					replyTo: "919876543210@s.whatsapp.net",
					role: "user",
					content: "Calculate 2+2",
					timestamp: messageTimestamp,
				},
				{
					role: "assistant",
					reasoning: "Invoke calc tool",
					toolCalls: [{ type: "valid", id: "c1", name: "calc", arguments: { expr: "2+2" } }],
				},
				{
					role: "tool",
					toolCallId: "c1",
					content: "4",
				},
				{
					role: "assistant",
					reasoning: "Reply with final result",
					content: "The result is 4.",
				},
			],
		};

		await repository.saveTurn(turnWithTools);

		const retrieved = await repository.getRecentTurns(42, 5);
		expect(retrieved).toHaveLength(1);
		expect(retrieved[0].id).toBe(1);
		expect(retrieved[0].startedAt).toEqual(turnWithTools.startedAt);
		expect(retrieved[0].completedAt).toEqual(turnWithTools.completedAt);
		expect(retrieved[0].messages).toHaveLength(4);

		const firstMessage = retrieved[0].messages[0];
		expect(firstMessage.role).toBe("user");
		if (firstMessage.role === "user") {
			expect(firstMessage.timestamp).toBeInstanceOf(Date);
			expect(firstMessage.timestamp).toEqual(messageTimestamp);
		}

		const [row] = await db.select().from(dialogueTurns).where(eq(dialogueTurns.userId, 42));
		expect(row.userQuery).toBe("Calculate 2+2");
		expect(row.assistantResponse).toBe("The result is 4.");
		expect(row.toolNames).toEqual(["calc"]);
		expect(row.reasoning).toEqual(["Invoke calc tool", "Reply with final result"]);
	});
});
