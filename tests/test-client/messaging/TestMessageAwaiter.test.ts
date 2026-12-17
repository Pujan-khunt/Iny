import { describe, it, expect, vi, afterEach } from "vitest";
import type { proto } from "@whiskeysockets/baileys";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";
import {
	ReplyTimeoutError,
	TestMessageAwaiter,
	type AwaitReplyOptions,
} from "../../../src/test-client/messaging/TestMessageAwaiter";

describe("TestMessageAwaiter", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("resolves on direct, extended, caption, and ephemeral replies while buffering under botJid", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply1" },
			message: {
				ephemeralMessage: {
					message: {
						extendedTextMessage: { text: "Dinner is Paneer Butter Masala" },
					},
				},
			},
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.success).toBe(true);
		expect(result.replyText).toBe("Dinner is Paneer Butter Masala");
		expect(result.replyMessageId).toBe("reply1");
		expect(buffer.getMessages("bot@s.whatsapp.net")).toHaveLength(1);
	});

	it("discovers bot LID via remoteJidAlt and matches follow-ups from cached LID alone", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("917019878545@s.whatsapp.net", buffer);

		const firstWait = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		awaiter.handleIncomingMessage({
			key: {
				remoteJid: "129322186711250:1@lid",
				remoteJidAlt: "917019878545@s.whatsapp.net",
				fromMe: false,
				id: "reply_lid_1",
			} as proto.IMessageKey,
			message: { conversation: "Dinner menu from LID" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const first = await firstWait;
		expect(first.replyText).toBe("Dinner menu from LID");

		// Second reply omits remoteJidAlt; cached normalized botLid should still match
		const secondWait = awaiter.awaitReply({
			sentMessageId: "sent2",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		awaiter.handleIncomingMessage({
			key: {
				remoteJid: "129322186711250@lid",
				fromMe: false,
				id: "reply_lid_2",
			},
			message: { conversation: "Follow-up from cached LID" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const second = await secondWait;
		expect(second.replyMessageId).toBe("reply_lid_2");
		expect(second.replyText).toBe("Follow-up from cached LID");
		expect(buffer.getMessages("917019878545@s.whatsapp.net")).toHaveLength(2);
	});

	it("buffers testGroupJid announcements with canonical JID matching and wrapped media detection", () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer, "group@g.us");

		awaiter.handleIncomingMessage({
			key: { remoteJid: "GROUP@G.US", fromMe: false, id: "grp_msg_1" },
			message: {
				ephemeralMessage: {
					message: {
						imageMessage: { caption: "Lunch Menu" },
					},
				},
			},
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const buffered = buffer.getMessages("group@g.us");
		expect(buffered).toHaveLength(1);
		expect(buffered[0]).toMatchObject({
			messageId: "grp_msg_1",
			text: "Lunch Menu",
			hasMedia: true,
		});
	});

	it("captures emoji reactions matching sentMessageId and ignores mismatched reactions", async () => {
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: new Date(Date.now() - 100),
			timeoutMs: 1_000,
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "react_other" },
			message: { reactionMessage: { text: "❌", key: { id: "other_msg" } } },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "react_match" },
			message: { reactionMessage: { text: "🍛", key: { id: "sent1" } } },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply1" },
			message: { conversation: "Your food is ready" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const result = await waitPromise;
		expect(result.replyText).toBe("Your food is ready");
		expect(result.reaction).toBe("🍛");
	});

	it("updates metadata from dispatch without mutating caller options and cleans up on dispatch failure", async () => {
		vi.useFakeTimers();
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const callerOptions: AwaitReplyOptions = {
			sentMessageId: "",
			sentTimestamp: new Date("2026-01-01T00:00:00.000Z"),
			timeoutMs: 1_000,
		};
		const dispatchedTimestamp = "2026-01-01T00:00:05.000Z";

		const replyPromise = awaiter.awaitReply(callerOptions, async () => ({
			sentMessageId: "dispatched_id",
			sentTimestamp: dispatchedTimestamp,
		}));

		// Allow dispatch promise microtask to resolve before message arrives
		await Promise.resolve();
		expect(callerOptions.sentMessageId).toBe("");

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply_after_dispatch" },
			message: { conversation: "Dispatched reply" },
			messageTimestamp: Math.floor(new Date(dispatchedTimestamp).getTime() / 1000),
		});

		const envelope = await replyPromise;
		expect(envelope.sentMessageId).toBe("dispatched_id");
		expect(envelope.sentTimestamp).toBe(dispatchedTimestamp);

		await expect(
			awaiter.awaitReply(callerOptions, async () => {
				throw new Error("send failed");
			}),
		).rejects.toThrow("send failed");

		// Timer from the failed dispatch must have been cleared
		expect(vi.getTimerCount()).toBe(0);
	});

	it("supersedes active awaiter cleanly even mid-dispatch without corrupting the replacement", async () => {
		vi.useFakeTimers();
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		let rejectFirstDispatch!: (err: Error) => void;
		const firstPromise = awaiter.awaitReply(
			{ sentMessageId: "first", sentTimestamp: new Date(), timeoutMs: 5_000 },
			() =>
				new Promise((_, reject) => {
					rejectFirstDispatch = reject;
				}),
		);

		const secondPromise = awaiter.awaitReply({
			sentMessageId: "second",
			sentTimestamp: new Date(),
			timeoutMs: 5_000,
		});

		await expect(firstPromise).rejects.toThrow("SUPERSEDED");

		// Late failure of the superseded dispatch must not clear or break secondPromise
		rejectFirstDispatch(new Error("late failure"));
		await Promise.resolve();

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "reply_second" },
			message: { conversation: "Second reply" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const second = await secondPromise;
		expect(second.replyMessageId).toBe("reply_second");
	});

	it("ignores fromMe, non-bot senders, and stale messages older than clock-skew tolerance", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-01-01T00:01:00.000Z"));
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const sentAt = new Date();
		const sentSec = Math.floor(sentAt.getTime() / 1000);

		const waitPromise = awaiter.awaitReply({
			sentMessageId: "sent1",
			sentTimestamp: sentAt,
			timeoutMs: 5_000,
		});

		// fromMe ignored
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: true, id: "self_msg" },
			message: { conversation: "My own message" },
			messageTimestamp: sentSec,
		});
		// Non-bot sender ignored
		awaiter.handleIncomingMessage({
			key: { remoteJid: "stranger@s.whatsapp.net", fromMe: false, id: "stranger_msg" },
			message: { conversation: "Wrong sender" },
			messageTimestamp: sentSec,
		});
		// Stale message (more than 2 seconds before sentAt) must not resolve the pending awaiter
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "stale_msg" },
			message: { conversation: "Old reply" },
			messageTimestamp: sentSec - 3,
		});

		// Fresh message resolves
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "fresh_msg" },
			message: { conversation: "Fresh reply" },
			messageTimestamp: sentSec,
		});

		const result = await waitPromise;
		expect(result.replyMessageId).toBe("fresh_msg");
	});

	it("rejects with ReplyTimeoutError carrying diagnostics when deadline expires", async () => {
		vi.useFakeTimers();
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const promise = awaiter.awaitReply({
			sentMessageId: "timeout_test_id",
			sentTimestamp: new Date(),
			timeoutMs: 500,
		});
		const assertion = expect(promise).rejects.toMatchObject({
			name: "ReplyTimeoutError",
			sentMessageId: "timeout_test_id",
			durationMs: expect.any(Number),
		});

		await vi.advanceTimersByTimeAsync(500);
		await assertion;
		await expect(promise).rejects.toBeInstanceOf(ReplyTimeoutError);
	});

	it("dispose() clears pending timer and rejects active awaiter with SHUTDOWN", async () => {
		vi.useFakeTimers();
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);

		const promise = awaiter.awaitReply({
			sentMessageId: "pending_shutdown",
			sentTimestamp: new Date(),
			timeoutMs: 10_000,
		});

		awaiter.dispose();

		await expect(promise).rejects.toThrow("SHUTDOWN: Test client is shutting down");
		expect(vi.getTimerCount()).toBe(0);
	});
});
