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

	it("buffers incoming group messages when testGroupJid is configured", () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer, "group@g.us");

		awaiter.handleIncomingMessage({
			key: { remoteJid: "group@g.us", fromMe: false, id: "grp_msg_1" },
			message: { conversation: "Operational notice: Lunch timing extended" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const buffered = buffer.getMessages("group@g.us");
		expect(buffered).toHaveLength(1);
		expect(buffered[0].messageId).toBe("grp_msg_1");
		expect(buffered[0].text).toBe("Operational notice: Lunch timing extended");
	});

	it("captures emoji reactions matching the sent message ID", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1000,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "react1" },
			message: { reactionMessage: { text: "🍛", key: { id: "sent1" } } },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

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

	it("extracts message text from ephemeral-wrapped message", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent_eph",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1000,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "eph1" },
			message: {
				ephemeralMessage: {
					message: {
						conversation: "Dinner is Paneer Butter Masala",
					},
				},
			},
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Dinner is Paneer Butter Masala");
	});

	it("attaches diagnostic fields to timeout error", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		try {
			await awaiter.awaitReply({
				sentMessageId: "timeout_test_id",
				sentTimestamp: new Date(),
				timeoutMs: 50,
			});
			expect.fail("Should have thrown timeout error");
		} catch (err: any) {
			expect(err.message).toContain("TIMEOUT");
			expect(typeof err.durationMs).toBe("number");
			expect(err.sentMessageId).toBe("timeout_test_id");
		}
	});
});
