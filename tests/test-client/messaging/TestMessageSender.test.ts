import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { TestMessageSender } from "../../../src/test-client/messaging/TestMessageSender";

describe("TestMessageSender", () => {
	it("sends text message strictly to configured bot JID", async () => {
		const mockSocket: any = {
			sendMessage: vi.fn().mockResolvedValue({ key: { id: "msg123" } }),
		};
		const mockSocketManager: any = { getSocket: () => mockSocket };
		const sender = new TestMessageSender(mockSocketManager, "bot@s.whatsapp.net", "group@g.us");

		const res = await sender.sendDirectMessage("Hello Bot");
		expect(res.sentMessageId).toBe("msg123");
		expect(mockSocket.sendMessage).toHaveBeenCalledWith("bot@s.whatsapp.net", {
			text: "Hello Bot",
		});
	});

	it("throws error if postGroupAnnouncement is called without text or media", async () => {
		const mockSocketManager: any = { getSocket: () => ({ sendMessage: vi.fn() }) };
		const sender = new TestMessageSender(mockSocketManager, "bot@s.whatsapp.net", "group@g.us");

		await expect(sender.postGroupAnnouncement({})).rejects.toThrow(
			"INVALID_PAYLOAD: At least text or mediaPath must be provided",
		);
	});

	it("posts group announcement with text to configured group JID", async () => {
		const mockSocket: any = {
			sendMessage: vi.fn().mockResolvedValue({ key: { id: "grp123" } }),
		};
		const mockSocketManager: any = { getSocket: () => mockSocket };
		const sender = new TestMessageSender(mockSocketManager, "bot@s.whatsapp.net", "group@g.us");

		const res = await sender.postGroupAnnouncement({ text: "Lunch timing extended" });
		expect(res.sentMessageId).toBe("grp123");
		expect(res.targetGroupJid).toBe("group@g.us");
		expect(mockSocket.sendMessage).toHaveBeenCalledWith("group@g.us", {
			text: "Lunch timing extended",
		});
	});

	it("posts group announcement with PDF document attachment", async () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sender-test-"));
		const pdfPath = path.join(tempDir, "menu.pdf");
		fs.writeFileSync(pdfPath, "%PDF-1.4 dummy content");

		const mockSocket: any = {
			sendMessage: vi.fn().mockResolvedValue({ key: { id: "pdf123" } }),
		};
		const mockSocketManager: any = { getSocket: () => mockSocket };
		const sender = new TestMessageSender(mockSocketManager, "bot@s.whatsapp.net", "group@g.us");

		const res = await sender.postGroupAnnouncement({ text: "Weekly Menu", mediaPath: pdfPath });
		expect(res.sentMessageId).toBe("pdf123");
		expect(res.hasMedia).toBe(true);
		expect(res.mediaType).toBe("application/pdf");

		fs.rmSync(tempDir, { recursive: true, force: true });
	});
});
