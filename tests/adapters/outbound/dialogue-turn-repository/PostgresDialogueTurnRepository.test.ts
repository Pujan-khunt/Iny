import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { PostgresDialogueTurnRepository } from "../../../../src/adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import type { NewDialogueTurn } from "../../../../src/core/entities/DialogueTurn";
import { LoggerPort } from "../../../../src/core/ports/LoggerPort";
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

	it("implements DialogueTurnRepositoryPort methods", () => {
		expect(repository.getRecentTurns).toBeDefined();
		expect(repository.saveTurn).toBeDefined();
	});

	beforeEach(async () => {
		vi.clearAllMocks();
		await sqlClient`TRUNCATE TABLE dialogue_turns RESTART IDENTITY CASCADE`;
		repository = new PostgresDialogueTurnRepository(db, mockLogger);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await close();
	});

	const createSampleTurn = (label: string, userId: number, dateStr: string): NewDialogueTurn => {
		return {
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
					id: `${label}-m2`,
					userId,
					role: "assistant",
					content: `Answer ${label}`,
					timestamp: new Date(new Date(dateStr).getTime() + 1000),
				},
			],
		};
	};

	it("should save turn and retrieve recent turns in chronological order (oldest to newest)", async () => {
		const turn1 = createSampleTurn("turn-1", 1, "2026-09-29T10:00:00Z");
		const turn2 = createSampleTurn("turn-2", 1, "2026-09-29T10:05:00Z");
		const turn3 = createSampleTurn("turn-3", 1, "2026-09-29T10:10:00Z");

		await repository.saveTurn(turn1);
		await repository.saveTurn(turn2);
		await repository.saveTurn(turn3);

		const recent = await repository.getRecentTurns(1, 2);
		expect(recent).toHaveLength(2);
		expect(recent[0].id).toBe(2);
		expect(recent[1].id).toBe(3);
		expect(mockLogger.debug).toHaveBeenCalledWith(
			"Saved dialogue turn to PostgreSQL",
			expect.objectContaining({ turnId: expect.any(Number), userId: 1 }),
		);
	});

	it("should return an empty array if maxTurns is 0 or negative", async () => {
		const turn = createSampleTurn("turn-1", 1, "2026-09-29T10:00:00Z");
		await repository.saveTurn(turn);

		expect(await repository.getRecentTurns(1, 0)).toEqual([]);
		expect(await repository.getRecentTurns(1, -5)).toEqual([]);
	});

	it("should isolate dialogue turns between different users", async () => {
		const turnA = createSampleTurn("turn-a", 10, "2026-09-29T10:00:00Z");
		const turnB = createSampleTurn("turn-b", 20, "2026-09-29T10:05:00Z");

		await repository.saveTurn(turnA);
		await repository.saveTurn(turnB);

		const userATurns = await repository.getRecentTurns(10, 10);
		expect(userATurns).toHaveLength(1);
		expect(userATurns[0].userId).toBe(10);

		const userBTurns = await repository.getRecentTurns(20, 10);
		expect(userBTurns).toHaveLength(1);
		expect(userBTurns[0].userId).toBe(20);
	});

	it("should reject invalid turns before writing to database", async () => {
		const badTurn: NewDialogueTurn = {
			userId: 1,
			startedAt: new Date(),
			completedAt: new Date(),
			messages: [
				{
					id: "bad-m1",
					userId: 1,
					role: "assistant",
					content: "orphaned",
					timestamp: new Date(),
				},
			],
		};

		await expect(repository.saveTurn(badTurn)).rejects.toThrow("Invalid turn");
	});

	it("should save and retrieve turns with tool calls and revive dates", async () => {
		const turnWithTools: NewDialogueTurn = {
			userId: 42,
			startedAt: new Date("2026-09-29T11:00:00Z"),
			completedAt: new Date("2026-09-29T11:00:05Z"),
			messages: [
				{
					id: "m1",
					userId: 42,
					replyTo: "919876543210@s.whatsapp.net",
					role: "user",
					content: "Calculate 2+2",
					timestamp: new Date("2026-09-29T11:00:00Z"),
				},
				{
					id: "m2",
					userId: 42,
					role: "assistant",
					toolCalls: [{ type: "valid", id: "c1", name: "calc", arguments: { expr: "2+2" } }],
					timestamp: new Date("2026-09-29T11:00:01Z"),
				},
				{
					id: "m3",
					userId: 42,
					role: "tool",
					toolCallId: "c1",
					name: "calc",
					content: "4",
					timestamp: new Date("2026-09-29T11:00:02Z"),
				},
				{
					id: "m4",
					userId: 42,
					role: "assistant",
					content: "The result is 4.",
					timestamp: new Date("2026-09-29T11:00:03Z"),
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
	});

	it("should log error and rethrow when saveTurn fails on database error", async () => {
		vi.spyOn(db, "insert").mockImplementationOnce(() => {
			throw new Error("DB insert failure");
		});
		const turn = createSampleTurn("turn-1", 1, "2026-09-29T10:00:00Z");

		await expect(repository.saveTurn(turn)).rejects.toThrow("DB insert failure");
		expect(mockLogger.error).toHaveBeenCalledWith("Failed to save dialogue turn to PostgreSQL", {
			error: expect.any(Error),
			userId: 1,
		});
	});

	it("should log error and rethrow when getRecentTurns fails on database error", async () => {
		vi.spyOn(db, "select").mockImplementationOnce(() => {
			throw new Error("DB select failure");
		});

		await expect(repository.getRecentTurns(1, 5)).rejects.toThrow("DB select failure");
		expect(mockLogger.error).toHaveBeenCalledWith(
			"Failed to retrieve dialogue turns from PostgreSQL",
			{ error: expect.any(Error), userId: 1, maxTurns: 5 },
		);
	});
});
