import type { WAMessage } from "@whiskeysockets/baileys";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DirectMessageInboundAdapter } from "../../../../src/adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { FoodAnnouncementInboundAdapter } from "../../../../src/adapters/inbound/whatsapp/FoodAnnouncementInboundAdapter";
import type { NormalizedWhatsAppMessage } from "../../../../src/adapters/inbound/whatsapp/router/NormalizedWhatsAppMessage";
import { WhatsAppMessageContentExtractor } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";
import { WhatsAppMessageNormalizer } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
import { WhatsAppMessageRouter } from "../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import { PostgresMessInboxAdapter } from "../../../../src/adapters/outbound/mess/postgres/PostgresMessInboxAdapter";
import { messInbox } from "../../../../src/adapters/outbound/mess/postgres/schema";
import { InMemoryToolRegistry } from "../../../../src/adapters/outbound/tool-registry/InMemoryToolRegistry";
import type { DialogueTurnRepositoryPort } from "../../../../src/core/ports/DialogueTurnRepositoryPort";
import type { ChatLLMPort } from "../../../../src/core/ports/ChatLLMPort";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";
import type { MessageFeedbackPort } from "../../../../src/core/ports/MessageFeedbackPort";
import type { MessInboxPort } from "../../../../src/core/ports/MessInboxPort";
import type { PromptRegistryPort } from "../../../../src/core/ports/PromptRegistryPort";
import type { UserIdentityPort } from "../../../../src/core/ports/UserIdentityPort";
import { AgentLoop } from "../../../../src/core/services/AgentLoop";
import { ConversationContextLoader } from "../../../../src/core/services/ConversationContextLoader";
import { HandleInboundMessNotice } from "../../../../src/core/use-cases/HandleInboundMessNotice";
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

describe("FoodAnnouncementInboundAdapter", () => {
	const targetGroupJid = "120363045678901234@g.us";

	function createAdapter(useCase: HandleInboundMessNotice, logger: LoggerPort) {
		return new FoodAnnouncementInboundAdapter({
			targetGroupJid,
			useCase,
			logger,
		});
	}

	function createUseCaseSpy() {
		const inbox: MessInboxPort = {
			addJob: vi.fn().mockResolvedValue("msg-id"),
			claimNextJob: vi.fn().mockResolvedValue(null),
		};
		const useCase = new HandleInboundMessNotice(inbox, createMockLogger());
		vi.spyOn(useCase, "onNewMessage");
		return useCase;
	}

	it("has name food-announcement and accepts notify and append upserts", () => {
		const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
		expect(adapter.name).toBe("food-announcement");
		expect(adapter.acceptedUpsertTypes).toEqual(["notify", "append"]);
	});

	describe("matches", () => {
		it("matches target group document message", () => {
			const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-doc-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: {
					type: "document",
					text: "menu.pdf",
					mimeType: "application/pdf",
				},
				downloadMedia: vi.fn(),
			};

			expect(adapter.matches(msg)).toBe(true);
		});

		it("matches target group image message", () => {
			const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-img-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "image", text: "menu.jpg", mimeType: "image/jpeg" },
				downloadMedia: vi.fn(),
			};

			expect(adapter.matches(msg)).toBe(true);
		});

		it("matches target group text message", () => {
			const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-txt-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "text", text: "Dinner is delayed", mimeType: null },
				downloadMedia: vi.fn(),
			};

			expect(adapter.matches(msg)).toBe(true);
		});

		it("rejects text messages with empty or whitespace-only content", () => {
			const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
			const emptyMsg: NormalizedWhatsAppMessage = {
				messageId: "food-empty-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "text", text: "", mimeType: null },
				downloadMedia: vi.fn(),
			};
			const whitespaceMsg: NormalizedWhatsAppMessage = {
				...emptyMsg,
				messageId: "food-ws-1",
				content: { type: "text", text: "   \n\t  ", mimeType: null },
			};

			expect(adapter.matches(emptyMsg)).toBe(false);
			expect(adapter.matches(whitespaceMsg)).toBe(false);
		});

		it("rejects direct messages and messages from other groups", () => {
			const adapter = createAdapter(createUseCaseSpy(), createMockLogger());
			const directMsg: NormalizedWhatsAppMessage = {
				messageId: "dm-1",
				chatJid: "919876543210@s.whatsapp.net",
				chatType: "direct",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "text", text: "Direct message", mimeType: null },
				downloadMedia: vi.fn(),
			};
			const otherGroupMsg: NormalizedWhatsAppMessage = {
				...directMsg,
				messageId: "other-grp-1",
				chatJid: "120999999999999999@g.us",
				chatType: "group",
				content: { type: "text", text: "Other group message", mimeType: null },
			};

			expect(adapter.matches(directMsg)).toBe(false);
			expect(adapter.matches(otherGroupMsg)).toBe(false);
		});

		it("rejects unsupported message type and logs diagnostic reason with rawKeys", () => {
			const mockLogger = createMockLogger();
			const adapter = createAdapter(createUseCaseSpy(), mockLogger);
			const unsupportedMsg: NormalizedWhatsAppMessage = {
				messageId: "food-unsupported-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: {
					type: "unsupported",
					text: null,
					mimeType: null,
					preview: "[unsupported: groupMentionedMessage]",
					rawKeys: ["groupMentionedMessage"],
				},
				downloadMedia: vi.fn(),
			};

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
			const useCase = createUseCaseSpy();
			const mockLogger = createMockLogger();
			const adapter = createAdapter(useCase, mockLogger);

			const fakeBuffer = Buffer.from("pdf-bytes");
			const downloadMedia = vi.fn().mockResolvedValue(fakeBuffer);
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-doc-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: {
					type: "document",
					text: "menu.pdf",
					mimeType: "application/pdf",
				},
				downloadMedia,
			};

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
			expect(useCase.onNewMessage).toHaveBeenCalledWith({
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
			const useCase = createUseCaseSpy();
			const mockLogger = createMockLogger();
			const adapter = createAdapter(useCase, mockLogger);

			const fakeBuffer = Buffer.from("image-bytes");
			const downloadMedia = vi.fn().mockResolvedValue(fakeBuffer);
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-img-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "123456789012345@lid",
				senderType: "lid",
				companionLidJid: null,
				fromMe: false,
				timestamp: 1793491250000,
				originalTimestamp: null,
				upsertType: "notify",
				content: { type: "image", text: "Menu photo", mimeType: "image/jpeg" },
				downloadMedia,
			};

			await adapter.handle(msg);

			expect(useCase.onNewMessage).toHaveBeenCalledWith({
				messageId: "food-img-1",
				senderJid: "123456789012345@lid",
				messageType: "media",
				textBody: "Menu photo",
				mediaBuffer: fakeBuffer,
				mediaMimeType: "image/jpeg",
				sentAt: new Date(1793491250000),
			});
		});

		it("skips media download and omits media fields for text messages", async () => {
			const useCase = createUseCaseSpy();
			const mockLogger = createMockLogger();
			const adapter = createAdapter(useCase, mockLogger);

			const downloadMedia = vi.fn().mockResolvedValue(null);
			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-text-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "text", text: "Lunch is ready", mimeType: null },
				downloadMedia,
			};

			await adapter.handle(msg);

			expect(downloadMedia).not.toHaveBeenCalled();
			expect(useCase.onNewMessage).toHaveBeenCalledWith({
				messageId: "food-text-1",
				senderJid: "919876543210@s.whatsapp.net",
				messageType: "text",
				textBody: "Lunch is ready",
				sentAt: new Date(1793491200000),
			});
		});

		it("throws with download phase logged when media download returns null", async () => {
			const useCase = createUseCaseSpy();
			const mockLogger = createMockLogger();
			const adapter = createAdapter(useCase, mockLogger);

			const msg: NormalizedWhatsAppMessage = {
				messageId: "food-fail-1",
				chatJid: targetGroupJid,
				chatType: "group",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				fromMe: false,
				timestamp: Date.now(),
				originalTimestamp: 1793491200000,
				upsertType: "notify",
				content: { type: "image", text: "Caption", mimeType: "image/jpeg" },
				downloadMedia: vi.fn().mockResolvedValue(null),
			};

			await expect(adapter.handle(msg)).rejects.toThrow(
				"Food announcement media download returned no content",
			);
			expect(useCase.onNewMessage).not.toHaveBeenCalled();
			expect(mockLogger.error).toHaveBeenCalledWith("Food announcement handling failed", {
				error: expect.any(Error),
				messageId: "food-fail-1",
				phase: "download",
			});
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
			useCase: new HandleInboundMessNotice(inboxAdapter, logger),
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
			new ConversationContextLoader(turns, logger),
			new AgentLoop(llm, registry, promptRegistry),
			registry,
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
