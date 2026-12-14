import type { WAMessage } from "@whiskeysockets/baileys";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectMessageInboundAdapter } from "../../../../src/adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { FoodAnnouncementInboundAdapter } from "../../../../src/adapters/inbound/whatsapp/FoodAnnouncementInboundAdapter";
import type {
	GroupWhatsAppMessage,
	NormalizedWhatsAppMessage,
} from "../../../../src/adapters/inbound/whatsapp/router/NormalizedWhatsAppMessage";
import { WhatsAppMessageContentExtractor } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";
import { WhatsAppMessageNormalizer } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
import { WhatsAppMessageRouter } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import { PostgresMessInboxAdapter } from "../../../../src/adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { messInbox } from "../../../../src/adapters/outbound/mess/postgres/schema";
import { InMemoryToolRegistry } from "../../../../src/adapters/outbound/tool-registry/InMemoryToolRegistry";
import type { ChatLLMPort } from "../../../../src/core/ports/ChatLLMPort";
import type { DialogueTurnRepositoryPort } from "../../../../src/core/ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import type { MessageFeedbackPort } from "../../../../src/core/ports/MessageFeedbackPort";
import type { MessInboxPort } from "../../../../src/core/ports/MessInboxPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import type { UserIdentityPort } from "../../../../src/core/ports/UserIdentityPort";
import { AgentLoop } from "../../../../src/core/services/AgentLoop";
import { ConversationContextLoader } from "../../../../src/core/services/ConversationContextLoader";
import { HandleIncomingUserMessage } from "../../../../src/core/use-cases/HandleIncomingUserMessage";
import { createPostgresTestDb } from "../../../helpers/postgresTestDb";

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

const TARGET_GROUP_JID = "120363045678901234@g.us";

function makeGroupMessage(overrides: Partial<GroupWhatsAppMessage> = {}): GroupWhatsAppMessage {
	return {
		messageId: "food-1",
		chatJid: TARGET_GROUP_JID,
		chatType: "group",
		senderJid: "919876543210@s.whatsapp.net",
		senderType: "pn",
		pushName: null,
		fromMe: false,
		timestamp: 1793491200000,
		upsertType: "notify",
		content: { type: "text", text: "Dinner is delayed", preview: "Dinner is delayed" },
		...overrides,
	};
}

describe("FoodAnnouncementInboundAdapter", () => {
	function createAdapter(inbox: MessInboxPort, logger: LoggerPort, groupJid = TARGET_GROUP_JID) {
		return new FoodAnnouncementInboundAdapter({
			targetGroupJid: groupJid,
			inbox,
			logger,
		});
	}

	function createMockInbox(): MessInboxPort {
		return {
			addJob: vi.fn().mockResolvedValue("msg-id"),
			claimNextJob: vi.fn().mockResolvedValue(null),
		};
	}

	it("has name food-announcement and accepts notify and append upserts", () => {
		const adapter = createAdapter(createMockInbox(), createMockLogger());
		expect(adapter.name).toBe("food-announcement");
		expect(adapter.acceptedUpsertTypes).toEqual(["notify", "append"]);
	});

	describe("matches", () => {
		it("matches target group document, image, and text messages", () => {
			const adapter = createAdapter(createMockInbox(), createMockLogger());

			expect(
				adapter.matches(
					makeGroupMessage({
						content: {
							type: "document",
							text: "menu.pdf",
							mimeType: "application/pdf",
							preview: "[document: menu.pdf] (application/pdf)",
							downloadMedia: vi.fn(),
						},
					}),
				),
			).toBe(true);

			expect(
				adapter.matches(
					makeGroupMessage({
						content: {
							type: "image",
							text: "menu.jpg",
							mimeType: "image/jpeg",
							preview: "menu.jpg (image/jpeg)",
							downloadMedia: vi.fn(),
						},
					}),
				),
			).toBe(true);

			expect(adapter.matches(makeGroupMessage())).toBe(true);
		});

		it("matches targetGroupJid using canonical JID equivalence (case/whitespace insensitive)", () => {
			const adapter = createAdapter(
				createMockInbox(),
				createMockLogger(),
				`  ${TARGET_GROUP_JID.toUpperCase()}  `,
			);

			expect(adapter.matches(makeGroupMessage())).toBe(true);
		});

		it("rejects text messages with empty or whitespace-only content and logs debug reason", () => {
			const mockLogger = createMockLogger();
			const adapter = createAdapter(createMockInbox(), mockLogger);

			expect(
				adapter.matches(
					makeGroupMessage({
						messageId: "food-empty-1",
						content: { type: "text", text: "", preview: "" },
					}),
				),
			).toBe(false);

			expect(
				adapter.matches(
					makeGroupMessage({
						messageId: "food-ws-1",
						content: { type: "text", text: "   \n\t  ", preview: "" },
					}),
				),
			).toBe(false);

			expect(mockLogger.debug).toHaveBeenCalledWith(
				"Food announcement handler skipped target group message",
				{
					messageId: "food-empty-1",
					reason: "empty_text",
					contentPreview: "",
				},
			);
		});

		it("rejects direct messages and messages from other groups", () => {
			const adapter = createAdapter(createMockInbox(), createMockLogger());
			const directMsg: NormalizedWhatsAppMessage = {
				messageId: "dm-1",
				chatJid: "919876543210@s.whatsapp.net",
				chatType: "direct",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				pushName: null,
				fromMe: false,
				timestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "text", text: "Direct message", preview: "Direct message" },
			};
			const otherGroupMsg = makeGroupMessage({
				messageId: "other-grp-1",
				chatJid: "120999999999999999@g.us",
			});

			expect(adapter.matches(directMsg)).toBe(false);
			expect(adapter.matches(otherGroupMsg)).toBe(false);
		});

		it("rejects unsupported message type and logs diagnostic reason with rawKeys", () => {
			const mockLogger = createMockLogger();
			const adapter = createAdapter(createMockInbox(), mockLogger);
			const unsupportedMsg = makeGroupMessage({
				messageId: "food-unsupported-1",
				content: {
					type: "unsupported",
					preview: "[unsupported: groupMentionedMessage]",
					rawKeys: ["groupMentionedMessage"],
				},
			});

			expect(adapter.matches(unsupportedMsg)).toBe(false);
			expect(mockLogger.debug).toHaveBeenCalledWith(
				"Food announcement handler skipped target group message",
				{
					messageId: "food-unsupported-1",
					reason: "unsupported_content_type",
					contentPreview: "[unsupported: groupMentionedMessage]",
					rawKeys: ["groupMentionedMessage"],
				},
			);
		});
	});

	describe("handle", () => {
		it("downloads media and enqueues NewMessJob for document messages", async () => {
			const inbox = createMockInbox();
			const mockLogger = createMockLogger();
			const adapter = createAdapter(inbox, mockLogger);

			const fakeBuffer = Buffer.from("pdf-bytes");
			const downloadMedia = vi.fn().mockResolvedValue(fakeBuffer);
			const msg = makeGroupMessage({
				messageId: "food-doc-1",
				content: {
					type: "document",
					text: "menu.pdf",
					mimeType: "application/pdf",
					preview: "[document: menu.pdf] (application/pdf)",
					downloadMedia,
				},
			});

			await adapter.handle(msg);

			expect(downloadMedia).toHaveBeenCalledTimes(1);
			expect(mockLogger.debug).toHaveBeenCalledWith(
				"Downloaded media attachment for food announcement",
				{
					messageId: "food-doc-1",
					mediaMimeType: "application/pdf",
					bufferSize: fakeBuffer.length,
				},
			);
			expect(inbox.addJob).toHaveBeenCalledWith({
				messageId: "food-doc-1",
				senderJid: "919876543210@s.whatsapp.net",
				messageType: "media",
				textBody: "menu.pdf",
				mediaBuffer: fakeBuffer,
				mediaMimeType: "application/pdf",
				sentAt: new Date(1793491200000),
			});
		});

		it("downloads media and enqueues NewMessJob for image messages", async () => {
			const inbox = createMockInbox();
			const adapter = createAdapter(inbox, createMockLogger());

			const fakeBuffer = Buffer.from("image-bytes");
			const downloadMedia = vi.fn().mockResolvedValue(fakeBuffer);
			const msg = makeGroupMessage({
				messageId: "food-img-1",
				senderJid: "123456789012345@lid",
				senderType: "lid",
				timestamp: 1793491250000,
				content: {
					type: "image",
					text: "Menu photo",
					mimeType: "image/jpeg",
					preview: "Menu photo (image/jpeg)",
					downloadMedia,
				},
			});

			await adapter.handle(msg);

			expect(inbox.addJob).toHaveBeenCalledWith({
				messageId: "food-img-1",
				senderJid: "123456789012345@lid",
				messageType: "media",
				textBody: "Menu photo",
				mediaBuffer: fakeBuffer,
				mediaMimeType: "image/jpeg",
				sentAt: new Date(1793491250000),
			});
		});

		it("enqueues text job directly without media fields", async () => {
			const inbox = createMockInbox();
			const adapter = createAdapter(inbox, createMockLogger());

			await adapter.handle(
				makeGroupMessage({
					messageId: "food-text-1",
					content: { type: "text", text: "Lunch is ready", preview: "Lunch is ready" },
				}),
			);

			expect(inbox.addJob).toHaveBeenCalledWith({
				messageId: "food-text-1",
				senderJid: "919876543210@s.whatsapp.net",
				messageType: "text",
				textBody: "Lunch is ready",
				sentAt: new Date(1793491200000),
			});
		});

		it.each([
			{ label: "null buffer", downloadResult: null },
			{ label: "empty 0-byte buffer", downloadResult: Buffer.alloc(0) },
		])(
			"throws with download phase logged when media download returns $label",
			async ({ downloadResult }) => {
				const inbox = createMockInbox();
				const mockLogger = createMockLogger();
				const adapter = createAdapter(inbox, mockLogger);

				const msg = makeGroupMessage({
					messageId: "food-fail-1",
					content: {
						type: "image",
						text: "Caption",
						mimeType: "image/jpeg",
						preview: "Caption (image/jpeg)",
						downloadMedia: vi.fn().mockResolvedValue(downloadResult),
					},
				});

				await expect(adapter.handle(msg)).rejects.toThrow(
					"Food announcement media download returned no content",
				);
				expect(inbox.addJob).not.toHaveBeenCalled();
				expect(mockLogger.error).toHaveBeenCalledWith("Food announcement handling failed", {
					error: expect.any(Error),
					messageId: "food-fail-1",
					phase: "download",
				});
			},
		);

		it("logs capture phase when inbox.addJob rejects", async () => {
			const inbox: MessInboxPort = {
				addJob: vi.fn().mockRejectedValue(new Error("Postgres connection lost")),
				claimNextJob: vi.fn(),
			};
			const mockLogger = createMockLogger();
			const adapter = createAdapter(inbox, mockLogger);

			await expect(adapter.handle(makeGroupMessage({ messageId: "food-db-fail" }))).rejects.toThrow(
				"Postgres connection lost",
			);
			expect(mockLogger.error).toHaveBeenCalledWith("Food announcement handling failed", {
				error: expect.any(Error),
				messageId: "food-db-fail",
				phase: "capture",
			});
		});

		it("returns early without side effects if handle receives a non-matching message", async () => {
			const inbox = createMockInbox();
			const adapter = createAdapter(inbox, createMockLogger());

			await adapter.handle(makeGroupMessage({ chatJid: "other@g.us" }));
			expect(inbox.addJob).not.toHaveBeenCalled();
		});
	});
});

describe("WhatsApp food router integration through PostgresMessInboxAdapter", () => {
	const group = "120363045678901234@g.us";
	const { db, sqlClient, close } = createPostgresTestDb();
	const inboxAdapter = new PostgresMessInboxAdapter(db);
	const sourceSeconds = 1_793_491_200;

	let logger: LoggerPort;
	let downloader: ReturnType<typeof vi.fn<() => Promise<Buffer>>>;
	let sender: {
		sendMessage: ReturnType<typeof vi.fn<(to: string, text: string) => Promise<void>>>;
	};
	let router: WhatsAppMessageRouter;

	function raw(id: string, overrides: Partial<WAMessage> = {}): WAMessage {
		return {
			key: { id, remoteJid: group, participant: "123456789012345:1@lid", fromMe: false },
			message: { conversation: "Today dinner is at the hostel." },
			messageTimestamp: sourceSeconds,
			...overrides,
		};
	}

	beforeEach(async () => {
		await sqlClient`TRUNCATE TABLE mess_inbox RESTART IDENTITY CASCADE`;
		logger = createMockLogger();
		downloader = vi.fn<() => Promise<Buffer>>().mockResolvedValue(Buffer.from("menu"));
		sender = {
			sendMessage: vi.fn<(to: string, text: string) => Promise<void>>().mockResolvedValue(),
		};

		const normalizer = new WhatsAppMessageNormalizer(
			logger,
			new WhatsAppMessageContentExtractor(
				logger,
				downloader as unknown as ConstructorParameters<typeof WhatsAppMessageContentExtractor>[1],
			),
		);
		const foodAdapter = new FoodAnnouncementInboundAdapter({
			targetGroupJid: group,
			inbox: inboxAdapter,
			logger,
		});

		const registry = new InMemoryToolRegistry(logger);
		const feedback: MessageFeedbackPort = {
			sendReadReceipt: async () => {},
			sendTypingIndicator: async () => {},
			sendReaction: async () => {},
			clearReaction: async () => {},
		};
		const llm: ChatLLMPort = {
			completeChat: async () => ({ type: "text", content: "DM response" }),
		};
		const turns: DialogueTurnRepositoryPort = {
			saveTurn: async () => {},
			getRecentTurns: async () => [],
		};
		const userIdentity: UserIdentityPort = {
			findOrCreateUser: vi.fn().mockResolvedValue(1),
			getDefaultVendor: vi.fn().mockResolvedValue(null),
			setDefaultVendor: vi.fn(),
		};
		const promptRegistry: PromptRegistryPort = {
			getPrompt: vi.fn().mockResolvedValue({
				id: 1,
				promptText: "Test assistant",
				version: 1,
				sha256: "sha-agent-system",
			}),
		};
		const directUseCase = new HandleIncomingUserMessage(
			sender,
			feedback,
			turns,
			new ConversationContextLoader(turns),
			new AgentLoop(llm, registry, promptRegistry),
			logger,
		);

		router = new WhatsAppMessageRouter(normalizer, logger)
			.register(foodAdapter)
			.register(
				new DirectMessageInboundAdapter(
					directUseCase,
					userIdentity,
					async () => "123456789012345@lid",
					logger,
				),
			);
	});

	afterAll(async () => {
		await close();
	});

	it("retains a working DM send path while food messages never send outbound replies", async () => {
		await router.handleUpsert({
			type: "notify",
			messages: [
				raw("dm", {
					key: { id: "dm", remoteJid: "919876543210@s.whatsapp.net" },
					messageTimestamp: undefined,
				}),
			],
		});

		expect(sender.sendMessage).toHaveBeenCalledExactlyOnceWith(
			"919876543210@s.whatsapp.net",
			"DM response",
		);
		expect(await db.select().from(messInbox)).toHaveLength(0);
	});

	it("queues text food message once in mess_inbox on duplicate redelivery without calling sender", async () => {
		await router.handleUpsert({ type: "notify", messages: [raw("live"), raw("live")] });

		const rows = await db.select().from(messInbox);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: "live",
			sender: "123456789012345@lid",
			messageType: "text",
			textBody: "Today dinner is at the hostel.",
			status: "queued",
			attemptCount: 0,
		});
		expect(rows[0]?.sentAt.getTime()).toBe(sourceSeconds * 1000);
		expect(downloader).not.toHaveBeenCalled();
		expect(sender.sendMessage).not.toHaveBeenCalled();
	});

	it("queues append historical deliveries identically into mess_inbox", async () => {
		await router.handleUpsert({ type: "append", messages: [raw("history")] });

		const rows = await db.select().from(messInbox);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.id).toBe("history");
		expect(rows[0]?.status).toBe("queued");
		expect(sender.sendMessage).not.toHaveBeenCalled();
	});

	it("never captures bot-authored or wrong-group messages or downloads their media", async () => {
		const attachment = { imageMessage: { caption: "Menu", mimetype: "image/jpeg" } };
		await router.handleUpsert({
			type: "notify",
			messages: [
				raw("bot", { key: { id: "bot", remoteJid: group, fromMe: true }, message: attachment }),
				raw("wrong", { key: { id: "wrong", remoteJid: "other@g.us" }, message: attachment }),
			],
		});

		expect(await db.select().from(messInbox)).toHaveLength(0);
		expect(downloader).not.toHaveBeenCalled();
		expect(sender.sendMessage).not.toHaveBeenCalled();
	});

	it("retries failed media download on redelivery without queuing the caption alone", async () => {
		const message = raw("media", {
			message: { imageMessage: { caption: "Today dinner changed", mimetype: "image/jpeg" } },
		});
		downloader
			.mockRejectedValueOnce(new Error("disconnected"))
			.mockRejectedValueOnce(new Error("disconnected"))
			.mockRejectedValueOnce(new Error("disconnected"));

		await router.handleUpsert({ type: "notify", messages: [message] });
		expect(await db.select().from(messInbox)).toHaveLength(0);
		expect(logger.error).toHaveBeenCalledWith("Food announcement handling failed", {
			error: expect.any(Error),
			messageId: "media",
			phase: "download",
		});

		await router.handleUpsert({ type: "notify", messages: [message] });
		const rows = await db.select().from(messInbox);
		expect(rows).toHaveLength(1);
		expect(rows[0]?.messageType).toBe("media");
		expect(rows[0]?.mediaBuffer?.equals(Buffer.from("menu"))).toBe(true);
		expect(sender.sendMessage).not.toHaveBeenCalled();
	});
});
