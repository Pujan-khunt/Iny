import { describe, it, expect } from "vitest";
import {
	RecentMessagesBuffer,
	type BufferedMessageItem,
} from "../../../src/test-client/messaging/RecentMessagesBuffer";

function makeMessage(messageId: string, remoteJid = "bot@s.whatsapp.net"): BufferedMessageItem {
	return {
		messageId,
		remoteJid,
		text: `text-${messageId}`,
		timestamp: `2026-01-01T00:00:0${messageId.length}Z`,
		hasMedia: false,
	};
}

describe("RecentMessagesBuffer", () => {
	const invalidCapacityCases = [0, -1, 1.5, Number.NaN];

	it.each(invalidCapacityCases)(
		"rejects non-positive or non-integer maxCapacity (%s)",
		(capacity) => {
			expect(() => new RecentMessagesBuffer(capacity)).toThrow(RangeError);
		},
	);

	it("filters by canonical JID and returns newest-first messages up to limit", () => {
		const buffer = new RecentMessagesBuffer(10);
		buffer.push(makeMessage("1", "919999999999@s.whatsapp.net"));
		buffer.push(makeMessage("grp", "120363000000000000@g.us"));
		buffer.push(makeMessage("2", "919999999999:5@S.WHATSAPP.NET"));
		buffer.push(makeMessage("3", "919999999999@s.whatsapp.net"));

		const botMsgs = buffer.getMessages("919999999999@s.whatsapp.net", 2);
		expect(botMsgs.map((m) => m.messageId)).toEqual(["3", "2"]);

		const groupMsgs = buffer.getMessages("120363000000000000@g.us");
		expect(groupMsgs.map((m) => m.messageId)).toEqual(["grp"]);
	});

	it("returns an empty array when limit is zero or negative", () => {
		const buffer = new RecentMessagesBuffer(5);
		buffer.push(makeMessage("1"));

		expect(buffer.getMessages("bot@s.whatsapp.net", 0)).toEqual([]);
		expect(buffer.getMessages("bot@s.whatsapp.net", -3)).toEqual([]);
	});

	it("enforces maxCapacity FIFO eviction order and exposes maxCapacity", () => {
		const buffer = new RecentMessagesBuffer(2);
		expect(buffer.maxCapacity).toBe(2);

		buffer.push(makeMessage("1"));
		buffer.push(makeMessage("2"));
		buffer.push(makeMessage("3"));

		const msgs = buffer.getMessages("bot@s.whatsapp.net", 10);
		expect(msgs.map((m) => m.messageId)).toEqual(["3", "2"]);
	});

	it("drains all messages or only those matching a specific JID", () => {
		const buffer = new RecentMessagesBuffer(10);
		buffer.push(makeMessage("b1", "919999999999:2@s.whatsapp.net"));
		buffer.push(makeMessage("g1", "120363000000000000@g.us"));
		buffer.push(makeMessage("b2", "919999999999@s.whatsapp.net"));

		const botDrained = buffer.drain("919999999999@s.whatsapp.net");
		expect(botDrained).toBe(2);
		expect(buffer.getMessages("919999999999@s.whatsapp.net")).toEqual([]);
		expect(buffer.getMessages("120363000000000000@g.us").map((m) => m.messageId)).toEqual(["g1"]);

		expect(buffer.drain()).toBe(1);
		expect(buffer.getMessages("120363000000000000@g.us")).toEqual([]);
	});
});
