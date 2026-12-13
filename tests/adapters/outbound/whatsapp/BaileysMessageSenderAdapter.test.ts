import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	BaileysMessageSenderAdapter,
	type BaileysTextSocket,
	type BaileysTextSocketProvider,
} from "../../../../src/adapters/outbound/whatsapp/BaileysMessageSenderAdapter";

describe("BaileysMessageSenderAdapter", () => {
	let mockSocket: BaileysTextSocket;
	let mockProvider: BaileysTextSocketProvider;

	beforeEach(() => {
		mockSocket = {
			sendMessage: vi.fn().mockResolvedValue({}),
		};
		mockProvider = {
			getSocket: vi.fn().mockReturnValue(mockSocket),
		};
	});

	it("should deliver text message via active socket", async () => {
		const sender = new BaileysMessageSenderAdapter(mockProvider);

		await sender.sendMessage("919876543210@s.whatsapp.net", "Hello user");

		expect(mockSocket.sendMessage).toHaveBeenCalledWith("919876543210@s.whatsapp.net", {
			text: "Hello user",
		});
	});

	it("should throw when WhatsApp socket is not connected", async () => {
		vi.mocked(mockProvider.getSocket).mockReturnValue(null);
		const sender = new BaileysMessageSenderAdapter(mockProvider);

		await expect(sender.sendMessage("919876543210@s.whatsapp.net", "Hello")).rejects.toThrow(
			"WhatsApp socket is not connected",
		);
		expect(mockSocket.sendMessage).not.toHaveBeenCalled();
	});

	it("should rethrow transport failures from socket.sendMessage", async () => {
		vi.mocked(mockSocket.sendMessage).mockRejectedValue(new Error("Transport write failure"));
		const sender = new BaileysMessageSenderAdapter(mockProvider);

		await expect(sender.sendMessage("919876543210@s.whatsapp.net", "Hello Iny")).rejects.toThrow(
			"Transport write failure",
		);
	});
});
