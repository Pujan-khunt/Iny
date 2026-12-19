import { type proto, useSqliteAuthState } from "@whiskeysockets/baileys";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	MessageTracker,
	ReplyTimeoutError,
} from "../../../.agents/plugins/iny-whatsapp-tester/src/whatsapp";

describe("iny-whatsapp-tester MessageTracker", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("resolves unwrapped ephemeral replies and buffers under botJid", async () => {
		const tracker = new MessageTracker("bot@s.whatsapp.net");
		const waitPromise = tracker.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply1" },
			message: {
				ephemeralMessage: {
					message: { extendedTextMessage: { text: "Dinner is Paneer Butter Masala" } },
				},
			},
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Dinner is Paneer Butter Masala");
		expect(result.replyMessageId).toBe("reply1");
		expect(tracker.getMessages("bot@s.whatsapp.net")).toHaveLength(1);
	});

	it("discovers bot LID via remoteJidAlt and matches follow-ups from cached LID alone", async () => {
		const tracker = new MessageTracker("917019878545@s.whatsapp.net");
		const firstWait = tracker.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		tracker.handleIncomingMessage({
			key: {
				remoteJid: "129322186711250:1@lid",
				remoteJidAlt: "917019878545@s.whatsapp.net",
				fromMe: false,
				id: "reply_lid_1",
			} as proto.IMessageKey,
			message: { conversation: "Dinner menu from LID" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});
		expect((await firstWait).replyText).toBe("Dinner menu from LID");

		const secondWait = tracker.awaitReply({
			sentMessageId: "sent2",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});
		tracker.handleIncomingMessage({
			key: { remoteJid: "129322186711250@lid", fromMe: false, id: "reply_lid_2" },
			message: { conversation: "Follow-up from cached LID" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const second = await secondWait;
		expect(second.replyMessageId).toBe("reply_lid_2");
		expect(second.replyText).toBe("Follow-up from cached LID");
		expect(tracker.getMessages("917019878545@s.whatsapp.net")).toHaveLength(2);
	});

	it("buffers group announcements with canonical JID matching and media detection", () => {
		const tracker = new MessageTracker("bot@s.whatsapp.net", "group@g.us");
		tracker.handleIncomingMessage({
			key: { remoteJid: "GROUP@G.US", fromMe: false, id: "grp_1" },
			message: {
				ephemeralMessage: { message: { imageMessage: { caption: "Lunch Menu" } } },
			},
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const buffered = tracker.getMessages("group@g.us");
		expect(buffered).toHaveLength(1);
		expect(buffered[0]).toMatchObject({
			messageId: "grp_1",
			text: "Lunch Menu",
			hasMedia: true,
		});
	});

	it("captures matching emoji reactions and ignores mismatched or stale messages", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-01T10:00:00.000Z"));

		const tracker = new MessageTracker("bot@s.whatsapp.net");
		const waitPromise = tracker.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(),
			timeoutMs: 1_000,
		});

		// Stale message (5s older than sentTimestamp, outside 2s clock skew tolerance)
		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "stale" },
			message: { conversation: "Old reply" },
			messageTimestamp: Math.floor(Date.now() / 1000) - 5,
		});
		// Mismatched reaction target
		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "rx1" },
			message: { reactionMessage: { text: "❌", key: { id: "other" } } },
		});
		// Matching reaction
		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "rx2" },
			message: { reactionMessage: { text: "✅", key: { id: "sent1" } } },
		});
		// Valid reply
		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "fresh" },
			message: { conversation: "Fresh reply" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.reaction).toBe("✅");
		expect(result.replyText).toBe("Fresh reply");
	});

	it("rejects on timeout, supersede, and dispose", async () => {
		vi.useFakeTimers();
		const tracker = new MessageTracker("bot@s.whatsapp.net");

		const timedOut = tracker.awaitReply({
			sentMessageId: "s1",
			sentTimestamp: new Date(),
			timeoutMs: 500,
		});
		const timedOutCheck = expect(timedOut).rejects.toBeInstanceOf(ReplyTimeoutError);
		await vi.advanceTimersByTimeAsync(500);
		await timedOutCheck;

		const first = tracker.awaitReply({
			sentMessageId: "s2",
			sentTimestamp: new Date(),
			timeoutMs: 5_000,
		});
		const second = tracker.awaitReply({
			sentMessageId: "s3",
			sentTimestamp: new Date(),
			timeoutMs: 5_000,
		});
		await expect(first).rejects.toThrow("SUPERSEDED");

		tracker.dispose();
		await expect(second).rejects.toThrow("SHUTDOWN");
	});

	it("supports scoped drain(botJid) while preserving group messages, and full drain()", () => {
		const tracker = new MessageTracker("bot@s.whatsapp.net", "group@g.us");
		tracker.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "b1" },
			message: { conversation: "Bot msg" },
		});
		tracker.handleIncomingMessage({
			key: { remoteJid: "group@g.us", fromMe: false, id: "g1" },
			message: { conversation: "Group msg" },
		});

		expect(tracker.drain("bot@s.whatsapp.net")).toBe(1);
		expect(tracker.getMessages("bot@s.whatsapp.net")).toHaveLength(0);
		expect(tracker.getMessages("group@g.us")).toHaveLength(1);
		expect(tracker.drain()).toBe(1);
		expect(tracker.getMessages("group@g.us")).toHaveLength(0);
	});

	it("opens and closes Baileys in-memory SQLite auth state cleanly", async () => {
		const { state, saveCreds, close } = await useSqliteAuthState({
			dbPath: ":memory:",
			driver: "node:sqlite",
		});
		try {
			expect(state.creds.registered).toBe(false);
			await saveCreds();
		} finally {
			close();
		}
	});
});
