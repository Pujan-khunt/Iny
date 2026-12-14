import { describe, it, expect, vi, beforeEach } from "vitest";
import type { WAMessage } from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../../../src/core/ports/LoggerPort";
import { WhatsAppMessageContentExtractor } from "../../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageContentExtractor";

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

function makeRaw(message: WAMessage["message"], id = "msg-1"): WAMessage {
	return {
		key: { id, remoteJid: "120363045678901234@g.us", fromMe: false },
		message,
	};
}

describe("WhatsAppMessageContentExtractor", () => {
	let logger: LoggerPort;

	beforeEach(() => {
		logger = createMockLogger();
	});

	describe("text extraction and preview formatting", () => {
		it("extracts conversation text with single-line whitespace preview", () => {
			const extractor = new WhatsAppMessageContentExtractor(logger);
			const content = extractor.extractContent(
				makeRaw({ conversation: "Hello,\nworld!   How are   you?" }),
			);

			expect(content).toEqual({
				type: "text",
				text: "Hello,\nworld!   How are   you?",
				preview: "Hello, world! How are you?",
			});
		});

		it("extracts extendedTextMessage text", () => {
			const extractor = new WhatsAppMessageContentExtractor(logger);
			const content = extractor.extractContent(
				makeRaw({ extendedTextMessage: { text: "Extended text" } }),
			);

			expect(content).toEqual({
				type: "text",
				text: "Extended text",
				preview: "Extended text",
			});
		});

		it("preserves exact 500-char preview and truncates previews exceeding 500 chars", () => {
			const extractor = new WhatsAppMessageContentExtractor(logger);
			const exact = "B".repeat(500);
			const over = "A".repeat(600);

			const exactContent = extractor.extractContent(makeRaw({ conversation: exact }));
			expect(exactContent.preview).toBe(exact);

			const overContent = extractor.extractContent(makeRaw({ conversation: over }));
			expect(overContent.preview).toBe(`${"A".repeat(500)} ... [truncated]`);
		});
	});

	describe("image extraction", () => {
		const imageCases = [
			{
				label: "with caption and explicit mimetype",
				imageMessage: { caption: "Special lunch menu", mimetype: "image/png" },
				expectedText: "Special lunch menu",
				expectedMime: "image/png",
				expectedPreview: "Special lunch menu (image/png)",
			},
			{
				label: "without caption and missing mimetype (defaults to image/jpeg)",
				imageMessage: {},
				expectedText: null,
				expectedMime: "image/jpeg",
				expectedPreview: "[image without caption] (image/jpeg)",
			},
			{
				label: "with whitespace-only caption",
				imageMessage: { caption: "   \n\t  ", mimetype: "image/webp" },
				expectedText: "   \n\t  ",
				expectedMime: "image/webp",
				expectedPreview: "[image without caption] (image/webp)",
			},
		];

		it.each(imageCases)(
			"$label",
			({ imageMessage, expectedText, expectedMime, expectedPreview }) => {
				const extractor = new WhatsAppMessageContentExtractor(logger);
				const content = extractor.extractContent(makeRaw({ imageMessage }));

				expect(content).toMatchObject({
					type: "image",
					text: expectedText,
					mimeType: expectedMime,
					preview: expectedPreview,
				});
			},
		);
	});

	describe("document extraction", () => {
		const docCases = [
			{
				label: "with fileName, caption, and explicit mimetype",
				documentMessage: {
					fileName: "menu.pdf",
					caption: "Weekly Mess Schedule",
					mimetype: "application/pdf",
				},
				expectedText: "Weekly Mess Schedule",
				expectedMime: "application/pdf",
				expectedPreview: "[document: menu.pdf] Weekly Mess Schedule (application/pdf)",
			},
			{
				label: "with fileName only",
				documentMessage: { fileName: "menu.pdf", mimetype: "application/pdf" },
				expectedText: "menu.pdf",
				expectedMime: "application/pdf",
				expectedPreview: "[document: menu.pdf] (application/pdf)",
			},
			{
				label: "with caption only and missing mimetype (defaults to application/pdf)",
				documentMessage: { caption: "Schedule" },
				expectedText: "Schedule",
				expectedMime: "application/pdf",
				expectedPreview: "[document] Schedule (application/pdf)",
			},
			{
				label: "with whitespace-only caption and no fileName",
				documentMessage: { caption: "   ", mimetype: "text/plain" },
				expectedText: "   ",
				expectedMime: "text/plain",
				expectedPreview: "[document] (text/plain)",
			},
		];

		it.each(docCases)(
			"$label",
			({ documentMessage, expectedText, expectedMime, expectedPreview }) => {
				const extractor = new WhatsAppMessageContentExtractor(logger);
				const content = extractor.extractContent(makeRaw({ documentMessage }));

				expect(content).toMatchObject({
					type: "document",
					text: expectedText,
					mimeType: expectedMime,
					preview: expectedPreview,
				});
			},
		);
	});

	describe("unsupported payloads", () => {
		const unsupportedCases = [
			{
				label: "unhandled protobuf payload keys",
				message: { audioMessage: { mimetype: "audio/ogg" }, messageContextInfo: {} },
				expectedKeys: ["audioMessage", "messageContextInfo"],
				expectedPreview: "[unsupported: audioMessage, messageContextInfo]",
			},
			{
				label: "empty message object",
				message: {},
				expectedKeys: [],
				expectedPreview: "[unsupported: empty]",
			},
			{
				label: "null message",
				message: null,
				expectedKeys: [],
				expectedPreview: "[unsupported: empty]",
			},
			{
				label: "undefined message",
				message: undefined,
				expectedKeys: [],
				expectedPreview: "[unsupported: empty]",
			},
		];

		it.each(unsupportedCases)("$label", ({ message, expectedKeys, expectedPreview }) => {
			const extractor = new WhatsAppMessageContentExtractor(logger);
			const content = extractor.extractContent(makeRaw(message));

			expect(content).toEqual({
				type: "unsupported",
				rawKeys: expectedKeys,
				preview: expectedPreview,
			});
		});
	});

	describe("lazy media download", () => {
		it("defers media download until invoked and returns Buffer directly", async () => {
			const raw = makeRaw({ imageMessage: { mimetype: "image/jpeg", caption: "Menu" } });
			const downloader = vi.fn().mockResolvedValue(Buffer.from("image-bytes"));
			const extractor = new WhatsAppMessageContentExtractor(logger, downloader as any);

			const content = extractor.extractContent(raw);
			expect(downloader).not.toHaveBeenCalled();
			expect(content.type).toBe("image");
			if (content.type !== "image") throw new Error("Expected image");

			const buffer = await content.downloadMedia();
			expect(downloader).toHaveBeenCalledExactlyOnceWith(raw, "buffer", {});
			expect(buffer?.toString()).toBe("image-bytes");
		});

		it("converts Uint8Array payloads into Buffer", async () => {
			const raw = makeRaw({
				documentMessage: { mimetype: "application/pdf", fileName: "menu.pdf" },
			});
			const downloader = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3]));
			const extractor = new WhatsAppMessageContentExtractor(logger, downloader as any);

			const content = extractor.extractContent(raw);
			if (content.type !== "document") throw new Error("Expected document");

			const buffer = await content.downloadMedia();
			expect(buffer).toEqual(Buffer.from([1, 2, 3]));
		});

		it("retries failed downloads and succeeds without logging warning", async () => {
			const raw = makeRaw({ imageMessage: { mimetype: "image/jpeg" } });
			const downloader = vi
				.fn()
				.mockRejectedValueOnce(new TypeError("fetch failed"))
				.mockResolvedValueOnce(Buffer.from("success-bytes"));
			const extractor = new WhatsAppMessageContentExtractor(logger, downloader as any, [0, 0]);

			const content = extractor.extractContent(raw);
			if (content.type !== "image") throw new Error("Expected image");

			const buffer = await content.downloadMedia();
			expect(buffer?.toString()).toBe("success-bytes");
			expect(downloader).toHaveBeenCalledTimes(2);
			expect(logger.warn).not.toHaveBeenCalled();
		});

		it("logs warning and returns null after exhausting all retries", async () => {
			const raw = makeRaw({ imageMessage: { mimetype: "image/jpeg" } }, "msg-fail");
			const downloader = vi.fn().mockRejectedValue(new Error("Socket disconnected"));
			const extractor = new WhatsAppMessageContentExtractor(logger, downloader as any, [5, 5]);

			const content = extractor.extractContent(raw);
			if (content.type !== "image") throw new Error("Expected image");

			const buffer = await content.downloadMedia();
			expect(buffer).toBeNull();
			expect(downloader).toHaveBeenCalledTimes(3);
			expect(logger.warn).toHaveBeenCalledWith(
				"Failed to download media for message",
				expect.objectContaining({
					error: expect.any(Error),
					messageId: "msg-fail",
					remoteJid: "120363045678901234@g.us",
				}),
			);
		});
	});
});
