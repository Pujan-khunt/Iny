import { describe, it, expect } from "vitest";
import { proto } from "@whiskeysockets/baileys";
import { TestMessageAwaiter } from "../../../src/test-client/messaging/TestMessageAwaiter";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";

describe("TestMessageAwaiter", () => {
	it("resolves when matching substantive incoming message arrives after sent timestamp", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1000,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply1" },
			message: { conversation: "Lunch is Rajma Rice" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Lunch is Rajma Rice");
		expect(result.replyMessageId).toBe("reply1");
	});

	it("resolves when reply arrives with remoteJid as LID and remoteJidAlt as botJid", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("917019878545@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1000,
		});

		const msg: proto.IWebMessageInfo = {
			key: {
				remoteJid: "129322186711250@lid",
				remoteJidAlt: "917019878545@s.whatsapp.net",
				fromMe: false,
				id: "reply_lid_1",
			} as proto.IMessageKey,
			message: { conversation: "Dinner menu from LID" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		};

		awaiter.handleIncomingMessage(msg);

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Dinner menu from LID");
		expect(result.replyMessageId).toBe("reply_lid_1");
		expect(buffer.getMessages("917019878545@s.whatsapp.net")).toHaveLength(1);
	});

	it("ignores stale messages arriving with timestamps older than sent timestamp", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(),
			timeoutMs: 100,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "stale1" },
			message: { conversation: "Old message" },
			messageTimestamp: Math.floor((Date.now() - 5000) / 1000),
		});

		await expect(waitPromise).rejects.toThrow("TIMEOUT");
	});

	it("captures emoji reactions and attaches to evidence envelope", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1000,
		});

		// Reaction arrives first
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "react1" },
			message: { reactionMessage: { text: "🍛", key: { id: "sent1" } } },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		// Then text message arrives
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply1" },
			message: { conversation: "Your food is ready" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Your food is ready");
		expect(result.reaction).toBe("🍛");
	});
});
