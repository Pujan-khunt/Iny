import { afterEach, describe, it, expect, vi, beforeEach } from "vitest";
import type { WAMessage } from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../../../src/core/ports/LoggerPort";
import { WhatsAppMessageRouter } from "../../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageRouter";
import { WhatsAppMessageNormalizer } from "../../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
import { WhatsAppMessageContentExtractor } from "../../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";
import type {
	NormalizedWhatsAppMessage,
	WhatsAppMessageHandler,
} from "../../../../../src/adapters/inbound/whatsapp/router/NormalizedWhatsAppMessage";

function createMockLogger(): LoggerPort {
	return {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn().mockReturnThis(),
	};
}

function createRouter(logger: LoggerPort): WhatsAppMessageRouter {
	const normalizer = new WhatsAppMessageNormalizer(
		logger,
		new WhatsAppMessageContentExtractor(logger),
	);
	return new WhatsAppMessageRouter(normalizer, logger);
}

describe("WhatsAppMessageRouter", () => {
	let logger: LoggerPort;
	let router: WhatsAppMessageRouter;

	beforeEach(() => {
		logger = createMockLogger();
		router = createRouter(logger);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("dispatches message to first matching handler and terminates evaluation", async () => {
		const handler1: WhatsAppMessageHandler = {
			name: "h1",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		const handler2: WhatsAppMessageHandler = {
			name: "h2",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};

		const registrationResult = router.register(handler1).register(handler2);
		expect(registrationResult).toBe(router);

		const raw = {
			key: { id: "m1", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "test" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [raw] });

		expect(handler1.matches).toHaveBeenCalledTimes(1);
		expect(handler1.handle).toHaveBeenCalledTimes(1);
		expect(handler2.matches).not.toHaveBeenCalled();
		expect(handler2.handle).not.toHaveBeenCalled();
	});

	it("skips handlers when upsert type does not match acceptedUpsertTypes", async () => {
		const notifyOnlyHandler: WhatsAppMessageHandler = {
			name: "notify-only",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		router.register(notifyOnlyHandler);

		const raw = {
			key: { id: "m2", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "append test" },
		} as WAMessage;

		await router.handleUpsert({ type: "append", messages: [raw] });

		expect(notifyOnlyHandler.matches).not.toHaveBeenCalled();
		expect(notifyOnlyHandler.handle).not.toHaveBeenCalled();
	});

	it("evaluates handlers declaring multiple accepted upsert types", async () => {
		const multiTypeHandler: WhatsAppMessageHandler = {
			name: "multi-type",
			acceptedUpsertTypes: ["notify", "append"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		router.register(multiTypeHandler);

		await router.handleUpsert({
			type: "append",
			messages: [
				{
					key: { id: "m3-append", remoteJid: "120363045678901234@g.us", fromMe: false },
					message: { conversation: "food announcement" },
				} as WAMessage,
			],
		});
		expect(multiTypeHandler.handle).toHaveBeenCalledTimes(1);

		await router.handleUpsert({
			type: "notify",
			messages: [
				{
					key: { id: "m3-notify", remoteJid: "120363045678901234@g.us", fromMe: false },
					message: { conversation: "food announcement" },
				} as WAMessage,
			],
		});
		expect(multiTypeHandler.handle).toHaveBeenCalledTimes(2);
	});

	it("logs unhandled supported message once at info level without rawKeys", async () => {
		const strictHandler: WhatsAppMessageHandler = {
			name: "strict-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(false),
			handle: vi.fn(),
		};
		router.register(strictHandler);

		await router.handleUpsert({
			type: "notify",
			messages: [
				{
					key: {
						id: "unhandled-text-id",
						remoteJid: "120363999999999999@g.us",
						participant: "919876543210@s.whatsapp.net",
						fromMe: false,
					},
					message: { conversation: "Random chat message" },
				} as WAMessage,
			],
		});

		expect(strictHandler.matches).toHaveBeenCalledTimes(1);
		expect(strictHandler.handle).not.toHaveBeenCalled();
		expect(logger.info).toHaveBeenCalledExactlyOnceWith("Unhandled incoming message ignored", {
			messageId: "unhandled-text-id",
			chatJid: "120363999999999999@g.us",
			senderJid: "919876543210@s.whatsapp.net",
			chatType: "group",
			contentType: "text",
			contentPreview: "Random chat message",
			upsertType: "notify",
		});
	});

	it("logs unhandled unsupported message at info level including rawKeys", async () => {
		await router.handleUpsert({
			type: "append",
			messages: [
				{
					key: {
						id: "unhandled-msg-id",
						remoteJid: "120363413801802358@g.us",
						participant: "202898550042793@lid",
						fromMe: false,
					},
					message: { groupMentionedMessage: { message: {} } },
				} as WAMessage,
			],
		});

		expect(logger.info).toHaveBeenCalledExactlyOnceWith("Unhandled incoming message ignored", {
			messageId: "unhandled-msg-id",
			chatJid: "120363413801802358@g.us",
			senderJid: "202898550042793@lid",
			chatType: "group",
			contentType: "unsupported",
			contentPreview: "[unsupported: groupMentionedMessage]",
			rawKeys: ["groupMentionedMessage"],
			upsertType: "append",
		});
	});

	it("skips messages when normalizer returns null", async () => {
		const handler: WhatsAppMessageHandler = {
			name: "any-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn(),
		};
		router.register(handler);

		await router.handleUpsert({ type: "notify", messages: [{} as WAMessage] });

		expect(handler.matches).not.toHaveBeenCalled();
		expect(handler.handle).not.toHaveBeenCalled();
		expect(logger.info).not.toHaveBeenCalled();
	});

	it("isolates handler failure, continues batch, and allows redelivery retry for failed messages only", async () => {
		const failingError = new Error("Handler exploded");
		const handler: WhatsAppMessageHandler = {
			name: "flaky-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockImplementation(async (msg: NormalizedWhatsAppMessage) => {
				if (msg.messageId === "msg-fail") {
					throw failingError;
				}
			}),
		};
		router.register(handler);

		const msg1 = {
			key: { id: "msg-fail", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "will fail" },
		} as WAMessage;
		const msg2 = {
			key: { id: "msg-success", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "will succeed" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [msg1, msg2] });

		expect(handler.handle).toHaveBeenCalledTimes(2);
		expect(logger.error).toHaveBeenCalledWith(
			"Handler failed during message processing",
			expect.objectContaining({
				error: failingError,
				handler: "flaky-handler",
				messageId: "msg-fail",
			}),
		);

		await router.handleUpsert({ type: "notify", messages: [msg1] });
		expect(handler.handle).toHaveBeenCalledTimes(3);

		await router.handleUpsert({ type: "notify", messages: [msg2] });
		expect(handler.handle).toHaveBeenCalledTimes(3);
	});

	it("isolates handler match predicate failure and proceeds to next handler", async () => {
		const matchError = new Error("Predicate explosion");
		const buggyHandler: WhatsAppMessageHandler = {
			name: "buggy-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockImplementation(() => {
				throw matchError;
			}),
			handle: vi.fn(),
		};
		const fallbackHandler: WhatsAppMessageHandler = {
			name: "fallback-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};

		router.register(buggyHandler).register(fallbackHandler);

		const raw = {
			key: { id: "msg-predicate-fail", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "test" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [raw] });

		expect(buggyHandler.matches).toHaveBeenCalledTimes(1);
		expect(buggyHandler.handle).not.toHaveBeenCalled();
		expect(logger.warn).toHaveBeenCalledWith(
			"Handler match predicate threw unexpected error",
			expect.objectContaining({
				error: matchError,
				handler: "buggy-handler",
				messageId: "msg-predicate-fail",
			}),
		);
		expect(fallbackHandler.matches).toHaveBeenCalledTimes(1);
		expect(fallbackHandler.handle).toHaveBeenCalledTimes(1);
	});

	it("drops duplicate messages that are currently in-flight", async () => {
		let resolveFirstCall!: () => void;
		const blockPromise = new Promise<void>((resolve) => {
			resolveFirstCall = resolve;
		});

		const handler: WhatsAppMessageHandler = {
			name: "async-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockImplementation(async () => {
				await blockPromise;
			}),
		};
		router.register(handler);

		const raw = {
			key: { id: "in-flight-dup-id", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "test in flight" },
		} as WAMessage;

		const firstDispatch = router.handleUpsert({ type: "notify", messages: [raw] });
		await router.handleUpsert({ type: "notify", messages: [raw] });

		resolveFirstCall();
		await firstDispatch;

		expect(handler.handle).toHaveBeenCalledTimes(1);
		expect(logger.debug).toHaveBeenCalledWith(
			"Dropping duplicate incoming WhatsApp stanza",
			expect.objectContaining({ messageId: "in-flight-dup-id", inFlight: true }),
		);
	});

	it("drops duplicate within 10-minute TTL window and allows reprocessing after TTL expires", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-01T00:00:00.000Z"));

		const handler: WhatsAppMessageHandler = {
			name: "simple-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		router.register(handler);

		const raw = {
			key: { id: "ttl-dup-id", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "test completed" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [raw] });
		expect(handler.handle).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(9 * 60 * 1000);
		await router.handleUpsert({ type: "notify", messages: [raw] });
		expect(handler.handle).toHaveBeenCalledTimes(1);
		expect(logger.debug).toHaveBeenCalledWith(
			"Dropping duplicate incoming WhatsApp stanza",
			expect.objectContaining({ messageId: "ttl-dup-id", inFlight: false }),
		);

		await vi.advanceTimersByTimeAsync(60 * 1000);
		await router.handleUpsert({ type: "notify", messages: [raw] });
		expect(handler.handle).toHaveBeenCalledTimes(2);
	});

	it("allows messages with distinct messageIds to process normally", async () => {
		const handler: WhatsAppMessageHandler = {
			name: "simple-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		router.register(handler);

		const raw1 = {
			key: { id: "msg-1", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "first" },
		} as WAMessage;
		const raw2 = {
			key: { id: "msg-2", remoteJid: "919876543210@s.whatsapp.net", fromMe: false },
			message: { conversation: "second" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [raw1, raw2] });
		expect(handler.handle).toHaveBeenCalledTimes(2);
	});

	it("enriches router info log with contentType and contentPreview", async () => {
		const handler: WhatsAppMessageHandler = {
			name: "food-announcement",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		router.register(handler);

		const raw = {
			key: { id: "announcement-log-id", remoteJid: "120363413801802358@g.us", fromMe: false },
			message: { conversation: "Tomorrow lunch menu" },
		} as WAMessage;

		await router.handleUpsert({ type: "notify", messages: [raw] });

		expect(logger.info).toHaveBeenCalledWith("Routed incoming message to handler", {
			messageId: "announcement-log-id",
			handler: "food-announcement",
			chatType: "group",
			contentType: "text",
			contentPreview: "Tomorrow lunch menu",
		});
	});

	it("drops outgoing/self stanzas early when fromMe is true without normalizing or dispatching", async () => {
		const normalizer = new WhatsAppMessageNormalizer(
			logger,
			new WhatsAppMessageContentExtractor(logger),
		);
		const spyNormalize = vi.spyOn(normalizer, "normalize");
		const customRouter = new WhatsAppMessageRouter(normalizer, logger);

		const handler: WhatsAppMessageHandler = {
			name: "test-handler",
			acceptedUpsertTypes: ["notify"],
			matches: vi.fn().mockReturnValue(true),
			handle: vi.fn().mockResolvedValue(undefined),
		};
		customRouter.register(handler);

		const raw = {
			key: { id: "self-msg-1", remoteJid: "919876543210@s.whatsapp.net", fromMe: true },
			message: { conversation: "bot message" },
		} as WAMessage;

		await customRouter.handleUpsert({ type: "notify", messages: [raw] });

		expect(logger.debug).toHaveBeenCalledWith("Dropping outgoing/self WhatsApp stanza", {
			messageId: "self-msg-1",
		});
		expect(spyNormalize).not.toHaveBeenCalled();
		expect(handler.matches).not.toHaveBeenCalled();
		expect(handler.handle).not.toHaveBeenCalled();
	});
});
