import { describe, it, expect, vi } from "vitest";
import { DirectMessageInboundAdapter } from "../../../../src/adapters/inbound/whatsapp/DirectMessageInboundAdapter";
import { NormalizedWhatsAppMessage } from "../../../../src/adapters/inbound/whatsapp/router/NormalizedWhatsAppMessage";
import { UserIdentityPort } from "../../../../src/core/ports/UserIdentityPort";
import { LoggerPort } from "../../../../src/core/ports/LoggerPort";

function makeDirectMessage(
	overrides: Partial<NormalizedWhatsAppMessage> = {},
): NormalizedWhatsAppMessage {
	return {
		messageId: "dm-1",
		chatJid: "919876543210@s.whatsapp.net",
		chatType: "direct",
		senderJid: "919876543210@s.whatsapp.net",
		senderType: "pn",
		companionLidJid: null,
		pushName: null,
		fromMe: false,
		timestamp: 1_700_000_000_000,
		originalTimestamp: 1_700_000_000_000,
		upsertType: "notify",
		content: { type: "text", text: "What is for lunch?", mimeType: null },
		downloadMedia: vi.fn(),
		...overrides,
	};
}

describe("DirectMessageInboundAdapter", () => {
	const createMockUseCase = () => ({
		execute: vi.fn().mockResolvedValue(undefined),
	});

	const createMockUserIdentity = (): UserIdentityPort => ({
		findOrCreateUser: vi.fn().mockResolvedValue(42),
		getDefaultVendor: vi.fn().mockResolvedValue("cheftalk_regular"),
		setDefaultVendor: vi.fn().mockResolvedValue("cheftalk_regular"),
	});

	const createMockLogger = (): LoggerPort => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn().mockReturnThis(),
	});

	it("has name direct-message and accepts notify upserts", () => {
		const adapter = new DirectMessageInboundAdapter(
			createMockUseCase() as any,
			createMockUserIdentity(),
			vi.fn().mockResolvedValue(null),
			createMockLogger(),
		);

		expect(adapter.name).toBe("direct-message");
		expect(adapter.acceptedUpsertTypes).toEqual(["notify"]);
	});

	describe("matches", () => {
		const matchCases = [
			{
				label: "matches direct non-empty text messages",
				msg: makeDirectMessage({
					content: { type: "text", text: "What is for lunch?", mimeType: null },
				}),
				expected: true,
			},
			{
				label: "rejects group chat messages",
				msg: makeDirectMessage({ chatJid: "120363045678901234@g.us", chatType: "group" }),
				expected: false,
			},
			{
				label: "rejects non-text direct messages",
				msg: makeDirectMessage({
					content: { type: "image", text: "Photo", mimeType: "image/jpeg" },
				}),
				expected: false,
			},
			{
				label: "rejects whitespace-only direct messages",
				msg: makeDirectMessage({ content: { type: "text", text: "   \t\n  ", mimeType: null } }),
				expected: false,
			},
			{
				label: "rejects empty direct messages",
				msg: makeDirectMessage({ content: { type: "text", text: "", mimeType: null } }),
				expected: false,
			},
		];

		it.each(matchCases)("$label", ({ msg, expected }) => {
			const adapter = new DirectMessageInboundAdapter(
				createMockUseCase() as any,
				createMockUserIdentity(),
				vi.fn().mockResolvedValue(null),
				createMockLogger(),
			);

			expect(adapter.matches(msg)).toBe(expected);
		});
	});

	describe("handle", () => {
		it("enrolls LID sender directly without calling resolveLidForPn and preserves pushName", async () => {
			const mockUseCase = createMockUseCase();
			const mockUserIdentity = createMockUserIdentity();
			const resolveLidForPn = vi.fn();
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				mockUserIdentity,
				resolveLidForPn,
				createMockLogger(),
			);

			const msg = makeDirectMessage({
				messageId: "dm-lid-1",
				chatJid: "123456789012345:2@lid",
				senderJid: "123456789012345:2@lid",
				senderType: "lid",
				companionLidJid: null,
				pushName: "Asha",
				timestamp: 1_700_000_001_000,
			});

			await adapter.handle(msg);

			expect(resolveLidForPn).not.toHaveBeenCalled();
			expect(mockUserIdentity.findOrCreateUser).toHaveBeenCalledWith({
				lidJid: "123456789012345@lid",
				phoneNumber: null,
				name: "Asha",
			});
			expect(mockUseCase.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "dm-lid-1",
					userId: 42,
					replyTo: "123456789012345@lid",
					role: "user",
					content: "What is for lunch?",
					timestamp: new Date(1_700_000_001_000),
				}),
			);
		});

		it("uses normalized companionLidJid and extracts phoneNumber digits for PN sender", async () => {
			const mockUseCase = createMockUseCase();
			const mockUserIdentity = createMockUserIdentity();
			const resolveLidForPn = vi.fn();
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				mockUserIdentity,
				resolveLidForPn,
				createMockLogger(),
			);

			const msg = makeDirectMessage({
				messageId: "dm-pn-companion",
				chatJid: "919876543210@s.whatsapp.net",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: "123456789012345:1@lid",
				pushName: "Pujan",
			});

			await adapter.handle(msg);

			expect(resolveLidForPn).not.toHaveBeenCalled();
			expect(mockUserIdentity.findOrCreateUser).toHaveBeenCalledWith({
				lidJid: "123456789012345@lid",
				phoneNumber: "919876543210",
				name: "Pujan",
			});
			expect(mockUseCase.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					userId: 42,
					replyTo: "919876543210@s.whatsapp.net",
				}),
			);
		});

		it("falls back to resolveLidForPn for PN-only messages and strips device suffix", async () => {
			const mockUseCase = createMockUseCase();
			const mockUserIdentity = createMockUserIdentity();
			const resolveLidForPn = vi
				.fn()
				.mockResolvedValue("999888777666@lid".replace("@lid", ":3@lid"));
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				mockUserIdentity,
				resolveLidForPn,
				createMockLogger(),
			);

			const msg = makeDirectMessage({
				messageId: "dm-pn-fallback",
				chatJid: "919876543210@s.whatsapp.net",
				senderJid: "919876543210@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
				pushName: undefined,
			});

			await adapter.handle(msg);

			expect(resolveLidForPn).toHaveBeenCalledWith("919876543210@s.whatsapp.net");
			expect(mockUserIdentity.findOrCreateUser).toHaveBeenCalledWith({
				lidJid: "999888777666@lid",
				phoneNumber: "919876543210",
				name: null,
			});
			expect(mockUseCase.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "dm-pn-fallback",
					userId: 42,
					replyTo: "919876543210@s.whatsapp.net",
				}),
			);
		});

		it("logs warning and returns early when sender LID cannot be resolved", async () => {
			const mockUseCase = createMockUseCase();
			const mockUserIdentity = createMockUserIdentity();
			const resolveLidForPn = vi.fn().mockResolvedValue(null);
			const mockLogger = createMockLogger();
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				mockUserIdentity,
				resolveLidForPn,
				mockLogger,
			);

			const msg = makeDirectMessage({
				messageId: "dm-unresolved",
				senderJid: "919999999999@s.whatsapp.net",
				senderType: "pn",
				companionLidJid: null,
			});

			await adapter.handle(msg);

			expect(resolveLidForPn).toHaveBeenCalledWith("919999999999@s.whatsapp.net");
			expect(mockUserIdentity.findOrCreateUser).not.toHaveBeenCalled();
			expect(mockUseCase.execute).not.toHaveBeenCalled();
			expect(mockLogger.warn).toHaveBeenCalledWith(
				"Direct message ignored: unable to resolve sender LID",
				undefined,
				{
					messageId: "dm-unresolved",
					senderJid: "919999999999@s.whatsapp.net",
				},
			);
		});

		it("rejects non-LID JID returned by resolveLidForPn", async () => {
			const mockUseCase = createMockUseCase();
			const mockUserIdentity = createMockUserIdentity();
			const resolveLidForPn = vi.fn().mockResolvedValue("919999999999@s.whatsapp.net");
			const mockLogger = createMockLogger();
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				mockUserIdentity,
				resolveLidForPn,
				mockLogger,
			);

			await adapter.handle(
				makeDirectMessage({
					messageId: "dm-non-lid-fallback",
					senderJid: "919999999999@s.whatsapp.net",
					senderType: "pn",
					companionLidJid: null,
				}),
			);

			expect(mockUserIdentity.findOrCreateUser).not.toHaveBeenCalled();
			expect(mockUseCase.execute).not.toHaveBeenCalled();
			expect(mockLogger.warn).toHaveBeenCalled();
		});

		it("handles message with null text by defaulting content to empty string", async () => {
			const mockUseCase = createMockUseCase();
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				createMockUserIdentity(),
				vi.fn().mockResolvedValue("123456789012345@lid"),
				createMockLogger(),
			);

			const msg = makeDirectMessage({
				messageId: "dm-empty-1",
				senderType: "lid",
				senderJid: "123456789012345@lid",
				chatJid: "123456789012345@lid",
				content: { type: "text", text: null, mimeType: null },
			});

			await adapter.handle(msg);

			expect(mockUseCase.execute).toHaveBeenCalledWith(
				expect.objectContaining({
					id: "dm-empty-1",
					content: "",
				}),
			);
		});

		it("propagates delivery failures thrown by useCase.execute", async () => {
			const mockUseCase = {
				execute: vi.fn().mockRejectedValueOnce(new Error("WhatsApp socket disconnected")),
			};
			const adapter = new DirectMessageInboundAdapter(
				mockUseCase as any,
				createMockUserIdentity(),
				vi.fn().mockResolvedValue("123456789012345@lid"),
				createMockLogger(),
			);

			const msg = makeDirectMessage({
				senderType: "lid",
				senderJid: "123456789012345@lid",
				chatJid: "123456789012345@lid",
			});

			await expect(adapter.handle(msg)).rejects.toThrow("WhatsApp socket disconnected");
		});
	});
});
