import { describe, it, expect } from "vitest";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";

describe("RecentMessagesBuffer", () => {
	it("records and retrieves messages for a specific JID", () => {
		const buffer = new RecentMessagesBuffer(5);
		buffer.push({
			messageId: "msg1",
			remoteJid: "bot@s.whatsapp.net",
			text: "Hello",
			timestamp: new Date().toISOString(),
			hasMedia: false,
		});

		const botMsgs = buffer.getMessages("bot@s.whatsapp.net", 5);
		expect(botMsgs).toHaveLength(1);
		expect(botMsgs[0].text).toBe("Hello");
	});

	it("drains all buffered messages cleanly", () => {
		const buffer = new RecentMessagesBuffer(5);
		buffer.push({
			messageId: "msg1",
			remoteJid: "bot@s.whatsapp.net",
			text: "Hello",
			timestamp: new Date().toISOString(),
			hasMedia: false,
		});

		const count = buffer.drain();
		expect(count).toBe(1);
		expect(buffer.getMessages("bot@s.whatsapp.net", 5)).toHaveLength(0);
	});

	it("enforces max capacity ring buffer behavior", () => {
		const buffer = new RecentMessagesBuffer(2);
		buffer.push({
			messageId: "1",
			remoteJid: "bot@s.whatsapp.net",
			text: "1",
			timestamp: "t1",
			hasMedia: false,
		});
		buffer.push({
			messageId: "2",
			remoteJid: "bot@s.whatsapp.net",
			text: "2",
			timestamp: "t2",
			hasMedia: false,
		});
		buffer.push({
			messageId: "3",
			remoteJid: "bot@s.whatsapp.net",
			text: "3",
			timestamp: "t3",
			hasMedia: false,
		});

		const msgs = buffer.getMessages("bot@s.whatsapp.net", 10);
		expect(msgs).toHaveLength(2);
		expect(msgs[0].messageId).toBe("3");
		expect(msgs[1].messageId).toBe("2");
	});
});
