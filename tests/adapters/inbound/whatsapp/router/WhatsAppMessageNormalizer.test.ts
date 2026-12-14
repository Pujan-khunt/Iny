import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { WAMessage, proto } from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../../../src/core/ports/LoggerPort";
import { WhatsAppMessageNormalizer } from "../../../../../src/adapters/inbound/whatsapp/router/WhatsAppMessageNormalizer";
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

describe("WhatsAppMessageNormalizer", () => {
	let logger: LoggerPort;
	let normalizer: WhatsAppMessageNormalizer;

	beforeEach(() => {
		logger = createMockLogger();
		normalizer = new WhatsAppMessageNormalizer(logger, new WhatsAppMessageContentExtractor(logger));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		{ label: "empty object", raw: {} as WAMessage },
		{ label: "empty key", raw: { key: {} } as WAMessage },
		{ label: "missing remoteJid", raw: { key: { id: "msg-1" } } as WAMessage },
		{
			label: "whitespace-only id",
			raw: { key: { id: "   ", remoteJid: "919876543210@s.whatsapp.net" } } as WAMessage,
		},
		{
			label: "whitespace-only remoteJid",
			raw: { key: { id: "msg-1", remoteJid: "   " } } as WAMessage,
		},
	])("returns null for malformed message: $label", ({ raw }) => {
		expect(normalizer.normalize(raw, "notify")).toBeNull();
	});

	it("normalizes direct PN text message, strips device suffix, and resolves companion LID", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-1",
				remoteJid: " 919876543210:2@s.whatsapp.net ",
				remoteJidAlt: "123456789012345:1@lid",
				fromMe: false,
			},
			pushName: "Pujan",
			message: { conversation: "Hello Iny" },
			messageTimestamp: 1727223000,
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			messageId: "msg-1",
			chatJid: "919876543210@s.whatsapp.net",
			chatType: "direct",
			senderJid: "919876543210@s.whatsapp.net",
			senderType: "pn",
			companionLidJid: "123456789012345@lid",
			pushName: "Pujan",
			fromMe: false,
			upsertType: "notify",
			timestamp: 1727223000000,
			content: { type: "text", text: "Hello Iny", preview: "Hello Iny" },
		});
	});

	it("returns null companionLidJid if remoteJidAlt is not a LID", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-alt-not-lid",
				remoteJid: "919876543210@s.whatsapp.net",
				remoteJidAlt: "919876543211@s.whatsapp.net",
				fromMe: false,
			},
			message: { conversation: "Hello" },
		};
		const result = normalizer.normalize(raw, "notify");
		expect(result?.chatType).toBe("direct");
		if (result?.chatType === "direct") {
			expect(result.companionLidJid).toBeNull();
		}
	});

	it("normalizes direct LID message and strips device suffix", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-lid-1",
				remoteJid: "123456789012345:4@lid",
				fromMe: false,
			},
			message: { extendedTextMessage: { text: "Hello from LID" } },
			messageTimestamp: 1727223000,
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatJid: "123456789012345@lid",
			chatType: "direct",
			senderJid: "123456789012345@lid",
			senderType: "lid",
			companionLidJid: null,
			pushName: null,
		});
	});

	it("strips device suffix from chatJid when remoteJid is LID and remoteJidAlt is PN", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-lid-pn-alt",
				remoteJid: "123456789012345:1@lid",
				remoteJidAlt: "919876543210:0@s.whatsapp.net",
				fromMe: false,
			},
			message: { conversation: "Hello from LID with PN alt" },
			messageTimestamp: 1727223000,
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatJid: "123456789012345@lid",
			chatType: "direct",
			senderJid: "919876543210@s.whatsapp.net",
			senderType: "pn",
			companionLidJid: "123456789012345@lid",
		});
	});

	it("does not misclassify non-PN chatJid as pn when remoteJidAlt is a LID", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-non-pn",
				remoteJid: "12345@newsletter",
				remoteJidAlt: "123456789012345@lid",
				fromMe: false,
			},
			message: { conversation: "Channel message" },
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatJid: "12345@newsletter",
			chatType: "direct",
			senderJid: "12345@newsletter",
			senderType: "unknown",
			companionLidJid: null,
		});
	});

	it.each([undefined, null, 0, -1, NaN, Infinity, -Infinity, 8640000000001])(
		"falls back to current time for invalid source timestamp %s",
		(messageTimestamp) => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date("2026-11-01T00:00:00.123Z"));

			const result = normalizer.normalize(
				{
					key: { id: "invalid-time", remoteJid: "919876543210@s.whatsapp.net" },
					message: { conversation: "Hello" },
					messageTimestamp,
				},
				"append",
			);

			expect(result?.timestamp).toBe(Date.parse("2026-11-01T00:00:00.123Z"));
			expect(result?.upsertType).toBe("append");
		},
	);

	it.each([
		1793491200,
		proto.WebMessageInfo.fromObject({ messageTimestamp: "1793491200" }).messageTimestamp,
	])("converts valid numeric and protobuf source timestamps to epoch ms", (messageTimestamp) => {
		const result = normalizer.normalize(
			{
				key: { id: "valid-time", remoteJid: "919876543210@s.whatsapp.net" },
				messageTimestamp,
			},
			"notify",
		);
		expect(result?.timestamp).toBe(1793491200000);
		expect(result?.upsertType).toBe("notify");
	});

	it("normalizes group message with participant sender and no companionLidJid", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-grp-1",
				remoteJid: "120363045678901234@g.us",
				participant: "919876543210:2@s.whatsapp.net",
				fromMe: false,
			},
			message: {
				imageMessage: {
					mimetype: "image/jpeg",
					caption: "Dinner Menu for today",
				},
			},
			messageTimestamp: 1727223000,
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatType: "group",
			chatJid: "120363045678901234@g.us",
			senderJid: "919876543210@s.whatsapp.net",
			senderType: "pn",
			content: { type: "image", text: "Dinner Menu for today", mimeType: "image/jpeg" },
		});
		expect(result && "companionLidJid" in result).toBe(false);
	});

	it("classifies group message without participant as unknown senderType instead of pn", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-grp-no-part",
				remoteJid: "120363045678901234@g.us",
				fromMe: false,
			},
			message: { conversation: "System-like group msg" },
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatType: "group",
			chatJid: "120363045678901234@g.us",
			senderJid: "120363045678901234@g.us",
			senderType: "unknown",
		});
	});

	it("resolves fallback raw.participant in group messages and strips LID device suffix", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-grp-top-part",
				remoteJid: "120363045678901234@g.us",
				fromMe: false,
			},
			participant: "123456789012345:3@lid",
			message: { conversation: "Hello group" },
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatType: "group",
			senderJid: "123456789012345@lid",
			senderType: "lid",
		});
	});

	it("normalizes broadcast channel message with unknown senderType when no participant exists", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-bcast-1",
				remoteJid: "1234567890@broadcast",
				fromMe: false,
			},
			message: { conversation: "Broadcast announcement" },
		};
		const result = normalizer.normalize(raw, "notify");

		expect(result).toMatchObject({
			chatType: "broadcast",
			chatJid: "1234567890@broadcast",
			senderJid: "1234567890@broadcast",
			senderType: "unknown",
		});
		expect(result && "companionLidJid" in result).toBe(false);
	});

	it("preserves fromMe true for bot-originated messages", () => {
		const raw: WAMessage = {
			key: {
				id: "msg-me-1",
				remoteJid: "919876543210@s.whatsapp.net",
				fromMe: true,
			},
			message: { conversation: "Bot response" },
		};
		const result = normalizer.normalize(raw, "notify");
		expect(result?.fromMe).toBe(true);
	});
});
