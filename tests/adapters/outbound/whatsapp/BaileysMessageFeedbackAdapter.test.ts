import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	BaileysMessageFeedbackAdapter,
	type BaileysFeedbackSocket,
	type BaileysFeedbackSocketProvider,
} from "../../../../src/adapters/outbound/whatsapp/BaileysMessageFeedbackAdapter";

describe("BaileysMessageFeedbackAdapter", () => {
	let mockSocket: BaileysFeedbackSocket;
	let mockProvider: BaileysFeedbackSocketProvider;

	beforeEach(() => {
		mockSocket = {
			readMessages: vi.fn().mockResolvedValue(undefined),
			sendPresenceUpdate: vi.fn().mockResolvedValue(undefined),
			sendMessage: vi.fn().mockResolvedValue({}),
		};
		mockProvider = {
			getSocket: vi.fn().mockReturnValue(mockSocket),
		};
	});

	describe("sendReadReceipt", () => {
		it("should transmit read receipt key to socket", async () => {
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await adapter.sendReadReceipt("user1@s.whatsapp.net", "msg-123");

			expect(mockSocket.readMessages).toHaveBeenCalledWith([
				{ remoteJid: "user1@s.whatsapp.net", id: "msg-123" },
			]);
		});

		it("should throw when socket is not connected", async () => {
			vi.mocked(mockProvider.getSocket).mockReturnValue(null);
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendReadReceipt("user1@s.whatsapp.net", "msg-123")).rejects.toThrow(
				"WhatsApp socket is not connected",
			);
			expect(mockSocket.readMessages).not.toHaveBeenCalled();
		});

		it("should rethrow when readMessages fails", async () => {
			vi.mocked(mockSocket.readMessages).mockRejectedValue(new Error("Transport socket failed"));
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendReadReceipt("user1@s.whatsapp.net", "msg-123")).rejects.toThrow(
				"Transport socket failed",
			);
		});
	});

	describe("sendTypingIndicator", () => {
		it.each([
			["typing", "composing"],
			["paused", "paused"],
		] as const)("should map %s state to %s presence update", async (state, expectedPresence) => {
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await adapter.sendTypingIndicator("user1@s.whatsapp.net", state);

			expect(mockSocket.sendPresenceUpdate).toHaveBeenCalledWith(
				expectedPresence,
				"user1@s.whatsapp.net",
			);
		});

		it("should throw when socket is not connected", async () => {
			vi.mocked(mockProvider.getSocket).mockReturnValue(null);
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendTypingIndicator("user1@s.whatsapp.net", "typing")).rejects.toThrow(
				"WhatsApp socket is not connected",
			);
		});

		it("should rethrow when sendPresenceUpdate fails", async () => {
			vi.mocked(mockSocket.sendPresenceUpdate).mockRejectedValue(
				new Error("Presence transport failed"),
			);
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendTypingIndicator("user1@s.whatsapp.net", "typing")).rejects.toThrow(
				"Presence transport failed",
			);
		});
	});

	describe("sendReaction & clearReaction", () => {
		it("should transmit reaction payload and empty string on clearReaction", async () => {
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await adapter.sendReaction("user1@s.whatsapp.net", "msg-123", "👀");
			expect(mockSocket.sendMessage).toHaveBeenCalledWith("user1@s.whatsapp.net", {
				react: {
					text: "👀",
					key: { remoteJid: "user1@s.whatsapp.net", id: "msg-123" },
				},
			});

			await adapter.clearReaction("user1@s.whatsapp.net", "msg-123");
			expect(mockSocket.sendMessage).toHaveBeenCalledWith("user1@s.whatsapp.net", {
				react: {
					text: "",
					key: { remoteJid: "user1@s.whatsapp.net", id: "msg-123" },
				},
			});
		});

		it("should throw when socket is not connected", async () => {
			vi.mocked(mockProvider.getSocket).mockReturnValue(null);
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendReaction("user1@s.whatsapp.net", "msg-123", "👀")).rejects.toThrow(
				"WhatsApp socket is not connected",
			);
		});

		it("should rethrow when sendMessage fails", async () => {
			vi.mocked(mockSocket.sendMessage).mockRejectedValue(new Error("Reaction transport failed"));
			const adapter = new BaileysMessageFeedbackAdapter(mockProvider);

			await expect(adapter.sendReaction("user1@s.whatsapp.net", "msg-123", "👀")).rejects.toThrow(
				"Reaction transport failed",
			);
		});
	});
});
