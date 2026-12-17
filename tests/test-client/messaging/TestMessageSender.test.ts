import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import type { WASocket } from "@whiskeysockets/baileys";
import { TestMessageSender } from "../../../src/test-client/messaging/TestMessageSender";
import type { TestClientSocketManager } from "../../../src/test-client/socket/TestClientSocketManager";

function createSenderHarness(
	options: {
		sendResult?: { key?: { id?: string } };
		testGroupJid?: string | null;
	} = {},
) {
	const sendResult = "sendResult" in options ? options.sendResult : { key: { id: "msg123" } };
	const testGroupJid = options.testGroupJid === undefined ? "group@g.us" : options.testGroupJid;
	const sendMessage = vi.fn().mockResolvedValue(sendResult);
	const socket = { sendMessage } as unknown as WASocket;
	const socketManager = {
		getSocket: () => socket,
	} as unknown as TestClientSocketManager;

	return {
		sendMessage,
		sender: new TestMessageSender(socketManager, "bot@s.whatsapp.net", testGroupJid),
	};
}

describe("TestMessageSender", () => {
	let tempDir: string | null = null;

	afterEach(() => {
		if (tempDir !== null) {
			fs.rmSync(tempDir, { recursive: true, force: true });
			tempDir = null;
		}
	});

	it("sends direct text messages strictly to botJid and falls back to empty id when missing", async () => {
		const { sender, sendMessage } = createSenderHarness({ sendResult: { key: { id: "msg123" } } });
		const res = await sender.sendDirectMessage("Hello Bot");

		expect(res.success).toBe(true);
		expect(res.sentMessageId).toBe("msg123");
		expect(res.sentTimestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		expect(sendMessage).toHaveBeenCalledWith("bot@s.whatsapp.net", { text: "Hello Bot" });

		const fallbackHarness = createSenderHarness({ sendResult: undefined });
		const fallback = await fallbackHarness.sender.sendDirectMessage("Ping");
		expect(fallback.sentMessageId).toBe("");
	});

	it("rejects empty or whitespace-only announcements and missing testGroupJid", async () => {
		const { sender } = createSenderHarness();

		await expect(sender.postGroupAnnouncement({})).rejects.toThrow(
			"INVALID_PAYLOAD: At least text or mediaPath must be provided",
		);
		await expect(sender.postGroupAnnouncement({ text: "   " })).rejects.toThrow(
			"INVALID_PAYLOAD: At least text or mediaPath must be provided",
		);

		const noGroup = createSenderHarness({ testGroupJid: null });
		await expect(noGroup.sender.postGroupAnnouncement({ text: "Lunch menu" })).rejects.toThrow(
			"MISSING_CONFIG: INY_TEST_GROUP_JID is not configured",
		);
	});

	it("posts text-only announcements strictly to testGroupJid", async () => {
		const { sender, sendMessage } = createSenderHarness({ sendResult: { key: { id: "grp123" } } });

		const res = await sender.postGroupAnnouncement({ text: "Lunch timing extended" });
		expect(res).toMatchObject({
			success: true,
			sentMessageId: "grp123",
			targetGroupJid: "group@g.us",
			hasMedia: false,
			mediaType: undefined,
		});
		expect(sendMessage).toHaveBeenCalledWith("group@g.us", {
			text: "Lunch timing extended",
		});
	});

	it("posts PDF document attachments asynchronously", async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sender-test-"));
		const pdfPath = path.join(tempDir, "menu.pdf");
		fs.writeFileSync(pdfPath, "%PDF-1.4 dummy content");

		const { sender, sendMessage } = createSenderHarness({ sendResult: { key: { id: "pdf123" } } });
		const res = await sender.postGroupAnnouncement({ text: "Weekly Menu", mediaPath: pdfPath });

		expect(res).toMatchObject({
			sentMessageId: "pdf123",
			hasMedia: true,
			mediaType: "application/pdf",
		});
		expect(sendMessage).toHaveBeenCalledWith("group@g.us", {
			document: Buffer.from("%PDF-1.4 dummy content"),
			mimetype: "application/pdf",
			caption: "Weekly Menu",
			fileName: "menu.pdf",
		});
	});

	const supportedImageCases = [
		{ ext: ".png", expectedMime: "image/png" },
		{ ext: ".jpg", expectedMime: "image/jpeg" },
		{ ext: ".jpeg", expectedMime: "image/jpeg" },
		{ ext: ".webp", expectedMime: "image/webp" },
	];

	it.each(supportedImageCases)(
		"posts $ext image attachments with $expectedMime mimetype",
		async ({ ext, expectedMime }) => {
			tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sender-test-"));
			const imagePath = path.join(tempDir, `menu${ext}`);
			fs.writeFileSync(imagePath, "fake-image-bytes");

			const { sender, sendMessage } = createSenderHarness({
				sendResult: { key: { id: "img123" } },
			});
			const res = await sender.postGroupAnnouncement({ mediaPath: imagePath });

			expect(res).toMatchObject({
				sentMessageId: "img123",
				hasMedia: true,
				mediaType: expectedMime,
			});
			expect(sendMessage).toHaveBeenCalledWith("group@g.us", {
				image: Buffer.from("fake-image-bytes"),
				caption: undefined,
				mimetype: expectedMime,
			});
		},
	);

	it("rejects missing media files with FILE_NOT_FOUND", async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sender-test-"));
		const missingPath = path.join(tempDir, "missing.pdf");
		const { sender } = createSenderHarness();

		await expect(sender.postGroupAnnouncement({ mediaPath: missingPath })).rejects.toThrow(
			`FILE_NOT_FOUND: Media file not found at ${missingPath}`,
		);
	});

	it("rejects unsupported media extensions with INVALID_MEDIA_TYPE before sending", async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sender-test-"));
		const txtPath = path.join(tempDir, "notes.txt");
		const noExtPath = path.join(tempDir, "menu");
		fs.writeFileSync(txtPath, "plain text");
		fs.writeFileSync(noExtPath, "raw bytes");

		const { sender, sendMessage } = createSenderHarness();

		await expect(sender.postGroupAnnouncement({ mediaPath: txtPath })).rejects.toThrow(
			'INVALID_MEDIA_TYPE: Unsupported media extension ".txt"',
		);
		await expect(sender.postGroupAnnouncement({ mediaPath: noExtPath })).rejects.toThrow(
			'INVALID_MEDIA_TYPE: Unsupported media extension "(none)"',
		);
		expect(sendMessage).not.toHaveBeenCalled();
	});
});
