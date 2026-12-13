/**
 * End-to-end regression replay suite verified against real PostgreSQL 16 (iny_test)
 * and the current Gen-2 mess + dialogue turn schemas.
 */
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationContextLoader } from "../../src/core/services/ConversationContextLoader";
import { PostgresDialogueTurnRepository } from "../../src/adapters/outbound/dialogue-turn-repository/postgres/PostgresDialogueTurnRepository";
import { dialogueTurns } from "../../src/adapters/outbound/dialogue-turn-repository/postgres/schema";
import { DeepseekLLMAdapter } from "../../src/adapters/outbound/llm/DeepseekLLMAdapter";
import { PostgresMessRepository } from "../../src/adapters/outbound/mess/postgres/PostgresMessRepository";
import { messInbox, messMeals } from "../../src/adapters/outbound/mess/postgres/schema";
import { PostgresPromptRegistryAdapter } from "../../src/adapters/outbound/prompt-registry/PostgresPromptRegistryAdapter";
import { InMemoryToolRegistry } from "../../src/adapters/outbound/tool-registry/InMemoryToolRegistry";
import type { NewDialogueTurn } from "../../src/core/entities/DialogueTurn";
import type { UserMessage } from "../../src/core/entities/Message";
import type { MealSlot, Vendor } from "../../src/core/entities/MessMeal";
import type { LoggerPort } from "../../src/core/ports/LoggerPort";
import type { MessageFeedbackPort } from "../../src/core/ports/MessageFeedbackPort";
import type { MessageSenderPort } from "../../src/core/ports/MessageSenderPort";
import type { UserIdentityPort } from "../../src/core/ports/UserIdentityPort";
import { AgentLoop } from "../../src/core/services/AgentLoop";
import { HandleIncomingUserMessage } from "../../src/core/use-cases/HandleIncomingUserMessage";
import { DisplayMessCardTool } from "../../src/tools/DisplayMessCardTool";
import { createPostgresTestDb } from "../helpers/postgresTestDb";

interface MockCompletionRequest {
	messages: Array<{ role: string; content?: string; tool_calls?: unknown }>;
}

const { mockCreate } = vi.hoisted(() => ({
	mockCreate: vi.fn<(request: MockCompletionRequest) => Promise<unknown>>(),
}));

vi.mock("openai", () => ({
	default: vi.fn().mockImplementation(function (
		this: { apiKey: string; baseURL: string; chat: unknown },
		config: { apiKey: string; baseURL: string },
	) {
		this.apiKey = config.apiKey;
		this.baseURL = config.baseURL;
		this.chat = { completions: { create: mockCreate } };
		return this;
	}),
}));

function createMockLogger(): LoggerPort {
	const logger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn(() => logger),
	};
	return logger;
}

describe("Production Dialogue Quality Regression Replay", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const mockLogger = createMockLogger();

	let chatRepo: PostgresDialogueTurnRepository;
	let messRepo: PostgresMessRepository;
	let contextLoader: ConversationContextLoader;
	let displayTool: DisplayMessCardTool;
	let registry: InMemoryToolRegistry;
	let deepseekLLMAdapter: DeepseekLLMAdapter;
	let agentLoop: AgentLoop;
	let senderMock: MessageSenderPort;
	let feedbackMock: MessageFeedbackPort;
	let useCase: HandleIncomingUserMessage;
	let messageSeq = 0;

	async function seedMeal(params: {
		mealDate: string;
		mealSlot: MealSlot;
		vendor: Vendor;
		items: string[];
		ingestedAt: Date;
	}): Promise<void> {
		messageSeq += 1;
		const messageId = `msg-regression-${messageSeq}`;
		await db.insert(messInbox).values({
			id: messageId,
			sender: "admin@s.whatsapp.net",
			sentAt: params.ingestedAt,
			status: "completed",
			attemptCount: 1,
			messageType: "text",
			textBody: `Menu for ${params.mealDate} ${params.mealSlot}`,
		});
		await db.insert(messMeals).values({
			messageId,
			mealDate: params.mealDate,
			mealSlot: params.mealSlot,
			vendor: params.vendor,
			items: params.items,
			status: "active",
			ingestedAt: params.ingestedAt,
		});
	}

	beforeEach(async () => {
		vi.clearAllMocks();
		messageSeq = 0;
		await sqlClient`TRUNCATE TABLE mess_inbox, dialogue_turns, prompt_versions RESTART IDENTITY CASCADE`;
		vi.spyOn(Date, "now").mockReturnValue(new Date("2026-10-31T07:03:00.000Z").getTime());

		const promptRegistry = new PostgresPromptRegistryAdapter(db);
		await promptRegistry.syncFromDisk(path.join(process.cwd(), "prompts"));

		chatRepo = new PostgresDialogueTurnRepository(db, mockLogger);
		messRepo = new PostgresMessRepository(db, mockLogger);
		contextLoader = new ConversationContextLoader(chatRepo, {
			maxTurns: 10,
			ttlMs: 24 * 60 * 60 * 1000,
		});
		const userIdentityStub: UserIdentityPort = {
			findOrCreateUser: vi.fn(),
			getDefaultVendor: vi.fn().mockResolvedValue(null),
			setDefaultVendor: vi.fn(),
		};
		displayTool = new DisplayMessCardTool(messRepo, userIdentityStub, () => new Date(Date.now()));
		registry = new InMemoryToolRegistry(mockLogger);
		registry.register(displayTool);
		deepseekLLMAdapter = new DeepseekLLMAdapter("mock-key", { logger: mockLogger });
		agentLoop = new AgentLoop(deepseekLLMAdapter, registry, promptRegistry, {
			maxToolIterations: 5,
		});
		senderMock = {
			sendMessage: vi.fn().mockResolvedValue(undefined),
		};
		feedbackMock = {
			sendReadReceipt: vi.fn().mockResolvedValue(undefined),
			sendTypingIndicator: vi.fn().mockResolvedValue(undefined),
			sendReaction: vi.fn().mockResolvedValue(undefined),
			clearReaction: vi.fn().mockResolvedValue(undefined),
		};
		useCase = new HandleIncomingUserMessage(
			senderMock,
			feedbackMock,
			chatRepo,
			contextLoader,
			agentLoop,
			mockLogger,
		);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	afterAll(async () => {
		await close();
	});

	describe("T45 - Stale Context Guard", () => {
		it("replays T45: stale Friday context produces IST timestamp prefix and triggers Saturday menu fetch", async () => {
			await seedMeal({
				mealDate: "2026-10-30",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Aloo Gobi", "Dal Tadka", "Roti", "Rice"],
				ingestedAt: new Date("2026-10-30T06:00:00Z"),
			});
			await seedMeal({
				mealDate: "2026-10-31",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Paneer Butter Masala", "Dal Makhani", "Naan", "Jeera Rice"],
				ingestedAt: new Date("2026-10-31T06:00:00Z"),
			});

			const fridayTurn: NewDialogueTurn = {
				userId: 45,
				messages: [
					{
						id: crypto.randomUUID(),
						userId: 45,
						replyTo: "919876543245@s.whatsapp.net",
						role: "user",
						content: "What is for lunch?",
						timestamp: new Date("2026-10-30T07:19:00.000Z"),
					},
					{
						role: "assistant",
						content: "🍽️ Lunch Menu: Aloo Gobi, Dal Tadka, Roti, Rice",
					},
				],
				startedAt: new Date("2026-10-30T07:18:55.000Z"),
				completedAt: new Date("2026-10-30T07:19:00.000Z"),
			};
			await chatRepo.saveTurn(fridayTurn);

			const incomingMsg: UserMessage = {
				id: crypto.randomUUID(),
				userId: 45,
				replyTo: "919876543245@s.whatsapp.net",
				role: "user",
				content: "Today's lunch",
				timestamp: new Date("2026-10-31T07:03:00.000Z"),
			};

			mockCreate.mockImplementation(async (request) => {
				const msgs = request.messages;
				const histUser = msgs.find(
					(m) => m.role === "user" && (m.content ?? "").includes("What is for lunch?"),
				);
				expect(histUser?.content).toBe("[Sent: 2026-10-30 12:49 IST] What is for lunch?");

				const activeUser = msgs[msgs.length - 1];
				expect(activeUser?.content).toBe("Today's lunch");

				return {
					choices: [
						{
							finish_reason: "tool_calls",
							message: {
								tool_calls: [
									{
										id: "call_disp_sat",
										type: "function",
										function: {
											name: "display_mess_card",
											arguments: JSON.stringify({
												mealSlot: "lunch",
												mealDate: "2026-10-31",
											}),
										},
									},
								],
							},
						},
					],
				};
			});

			await useCase.execute(incomingMsg);

			expect(mockCreate).toHaveBeenCalledTimes(1);
			expect(senderMock.sendMessage).toHaveBeenCalledTimes(1);
			const sentText = vi.mocked(senderMock.sendMessage).mock.calls[0]?.[1];
			expect(sentText).toContain("Paneer Butter Masala");
			expect(sentText).toContain("Dal Makhani");
			expect(sentText).not.toContain("Aloo Gobi");

			const turns = await db.select().from(dialogueTurns).where(eq(dialogueTurns.userId, 45));
			expect(turns).toHaveLength(2);
		});
	});

	describe("T50 - Deterministic Missing Menu Notice", () => {
		it("replays T50: returns deterministic missing menu notice without cancellation hallucinations", async () => {
			const result = await displayTool.execute(
				{
					mealDate: "2026-11-01",
					mealSlot: "breakfast",
					vendor: "cheftalk_regular",
				},
				{ userId: 50 },
			);

			expect(result.isTerminal).toBe(true);
			expect(result.content).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk breakfast on Tomorrow, Sunday, 1st Nov.",
			);
			expect(result.content.toLowerCase()).not.toContain("not serving");
			expect(result.content.toLowerCase()).not.toContain("cancelled");
			expect(result.content.toLowerCase()).not.toContain("holiday");
			expect(result.content.toLowerCase()).not.toContain("closed");
		});

		it("replays T50: delivers missing menu notice via early termination with zero follow-up hallucination", async () => {
			const userMsg: UserMessage = {
				id: crypto.randomUUID(),
				userId: 50,
				replyTo: "919876543250@s.whatsapp.net",
				role: "user",
				content: "Breakfast menu for tomorrow",
				timestamp: new Date("2026-10-31T07:03:00.000Z"),
			};

			mockCreate.mockResolvedValueOnce({
				choices: [
					{
						finish_reason: "tool_calls",
						message: {
							tool_calls: [
								{
									id: "call_t50_missing",
									type: "function",
									function: {
										name: "display_mess_card",
										arguments: JSON.stringify({
											mealDate: "2026-11-01",
											mealSlot: "breakfast",
											vendor: "cheftalk_regular",
										}),
									},
								},
							],
						},
					},
				],
			});

			await useCase.execute(userMsg);

			expect(mockCreate).toHaveBeenCalledTimes(1);
			expect(senderMock.sendMessage).toHaveBeenCalledTimes(1);
			const sentText = vi.mocked(senderMock.sendMessage).mock.calls[0]?.[1];
			expect(sentText).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk breakfast on Tomorrow, Sunday, 1st Nov.",
			);
			expect(sentText?.toLowerCase()).not.toContain("not serving");
			expect(sentText?.toLowerCase()).not.toContain("cancelled");
		});
	});

	describe("T15 / T16 - Vendor Preference Retention and Dialogue Persistence", () => {
		it("replays T15 / T16: retains user vendor preference and tool-call records while compacting raw tool bloat", async () => {
			const priorTurnTime = new Date(Date.now() - 2 * 60 * 60 * 1000);
			const priorTurn: NewDialogueTurn = {
				userId: 15,
				messages: [
					{
						id: crypto.randomUUID(),
						userId: 15,
						replyTo: "919876543215@s.whatsapp.net",
						role: "user",
						content: "I am subscribed to cheftalk this month",
						timestamp: priorTurnTime,
					},
					{
						role: "assistant",
						toolCalls: [
							{
								id: "call_pref_1",
								name: "query_mess_details",
								type: "valid",
								arguments: { query: "cheftalk" },
							},
						],
					},
					{
						role: "tool",
						toolCallId: "call_pref_1",
						content: JSON.stringify({ rawDebugData: "extensive database json dump", items: [] }),
					},
					{
						role: "assistant",
						content: "Got it! I will remember you are subscribed to Cheftalk.",
					},
				],
				startedAt: new Date(priorTurnTime.getTime() - 5000),
				completedAt: priorTurnTime,
			};
			await chatRepo.saveTurn(priorTurn);

			const retrievedContext = await contextLoader.loadContext(15, mockLogger);
			expect(retrievedContext).toHaveLength(4);
			expect(retrievedContext[0].content).toBe("I am subscribed to cheftalk this month");
			expect(
				retrievedContext[1].role === "assistant" && retrievedContext[1].toolCalls !== undefined,
			).toBe(true);
			expect(retrievedContext[2].role).toBe("tool");
			expect(retrievedContext[2].content).toBe("[Tool output omitted from history]");
			expect(retrievedContext[3].content).toBe(
				"Got it! I will remember you are subscribed to Cheftalk.",
			);

			await seedMeal({
				mealDate: "2026-10-31",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Dum Aloo", "Jeera Rice", "Chapati", "Curd"],
				ingestedAt: new Date(),
			});

			const activeMsg: UserMessage = {
				id: crypto.randomUUID(),
				userId: 15,
				replyTo: "919876543215@s.whatsapp.net",
				role: "user",
				content: "menu",
				timestamp: new Date("2026-10-31T07:03:00.000Z"),
			};

			mockCreate.mockImplementation(async (request) => {
				const msgs = request.messages;
				const prefMsg = msgs.find(
					(m) =>
						m.role === "user" &&
						(m.content ?? "").includes("I am subscribed to cheftalk this month"),
				);
				expect(prefMsg).toBeDefined();
				expect(prefMsg?.content).toMatch(
					/^\[Sent: \d{4}-\d{2}-\d{2} \d{2}:\d{2} IST\] I am subscribed to cheftalk this month$/,
				);

				expect(
					msgs.some((m) => m.content === "Got it! I will remember you are subscribed to Cheftalk."),
				).toBe(true);

				expect(msgs.some((m) => m.role === "assistant" && m.tool_calls)).toBe(true);
				expect(
					msgs.some((m) => m.role === "tool" && m.content === "[Tool output omitted from history]"),
				).toBe(true);
				expect(msgs.some((m) => (m.content ?? "").includes("rawDebugData"))).toBe(false);

				expect(msgs[msgs.length - 1]?.content).toBe("menu");

				return {
					choices: [
						{
							finish_reason: "tool_calls",
							message: {
								tool_calls: [
									{
										id: "call_disp_cheftalk",
										type: "function",
										function: {
											name: "display_mess_card",
											arguments: JSON.stringify({
												mealSlot: "lunch",
												mealDate: "2026-10-31",
												vendor: "cheftalk_regular",
											}),
										},
									},
								],
							},
						},
					],
				};
			});

			await useCase.execute(activeMsg);

			expect(mockCreate).toHaveBeenCalledTimes(1);
			expect(senderMock.sendMessage).toHaveBeenCalledTimes(1);
			const sentText = vi.mocked(senderMock.sendMessage).mock.calls[0]?.[1];
			expect(sentText).toContain("Cheftalk");
			expect(sentText).toContain("Dum Aloo");
		});
	});
});
