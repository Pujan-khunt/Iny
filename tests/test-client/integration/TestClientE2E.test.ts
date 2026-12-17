import { describe, it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory";
import type { WASocket } from "@whiskeysockets/baileys";
import type { TestClientConfig } from "../../../src/test-client/config/TestClientConfig";
import { TestClientMcpServer } from "../../../src/test-client/mcp/TestClientMcpServer";
import type { RecentMessagesEnvelope } from "../../../src/test-client/mcp/ToolExecutor";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";
import {
	TestMessageAwaiter,
	type EvidenceEnvelope,
} from "../../../src/test-client/messaging/TestMessageAwaiter";
import { TestMessageSender } from "../../../src/test-client/messaging/TestMessageSender";
import type { TestClientSocketManager } from "../../../src/test-client/socket/TestClientSocketManager";

function parseJsonResult<T>(result: unknown): T {
	const typed = result as { content: Array<{ type: string; text?: string }> };
	const text = typed.content.find((part) => part.type === "text")?.text ?? "{}";
	return JSON.parse(text) as T;
}

describe("TestClient End-to-End Workflow", () => {
	let activeServer: TestClientMcpServer | null = null;
	let activeClient: Client | null = null;

	afterEach(async () => {
		await activeClient?.close().catch(() => {});
		await activeServer?.stop().catch(() => {});
		activeClient = null;
		activeServer = null;
	});

	async function createE2EHarness() {
		let resolveSent!: () => void;
		const sentSignal = new Promise<void>((resolve) => {
			resolveSent = resolve;
		});

		const sendMessage = vi.fn().mockImplementation(async (jid: string) => {
			const id = jid === "group@g.us" ? "msg_group_1" : "msg_out_1";
			if (jid === "bot@s.whatsapp.net") {
				resolveSent();
			}
			return { key: { id } };
		});

		const socket = { sendMessage } as unknown as WASocket;
		const socketMgr = {
			getSocket: () => socket,
			getStatus: () => ({
				isConnected: true,
				targetBotJid: "bot@s.whatsapp.net",
				targetGroupJid: "group@g.us",
				authDir: "/tmp/auth",
				logFile: "/tmp/test.log",
				uptimeSeconds: 1,
			}),
			hasCredentials: () => true,
		} as unknown as TestClientSocketManager;

		const config: TestClientConfig = {
			authDir: "/tmp/auth",
			logFile: "/tmp/test.log",
			botJid: "bot@s.whatsapp.net",
			testGroupJid: "group@g.us",
			logLevel: "silent",
		};

		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter(config.botJid, buffer, config.testGroupJid);
		const sender = new TestMessageSender(socketMgr, config.botJid, config.testGroupJid);
		const server = new TestClientMcpServer(socketMgr, sender, awaiter, buffer, config);

		const client = new Client({ name: "e2e-client", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
		await Promise.all([server.start(serverTransport), client.connect(clientTransport)]);

		activeServer = server;
		activeClient = client;

		return { client, awaiter, buffer, sentSignal, sendMessage };
	}

	it("executes full chat_with_bot cycle over MCP while preserving buffered group announcements", async () => {
		const { client, awaiter, buffer, sentSignal } = await createE2EHarness();

		// Pre-populate a group announcement that must survive chat_with_bot's bot-scoped drain.
		awaiter.handleIncomingMessage({
			key: { remoteJid: "group@g.us", fromMe: false, id: "existing_group_1" },
			message: { conversation: "Breakfast at 8am" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const replyPromise = client.callTool({
			name: "chat_with_bot",
			arguments: { message: "What is for dinner?", timeoutMs: 2_000 },
		});

		await sentSignal;
		// Flush the microtask chain so awaitReply's dispatch() records sentMessageId before the reply arrives.
		await new Promise<void>((resolve) => setImmediate(resolve));

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "bot_react_1" },
			message: { reactionMessage: { text: "🍛", key: { id: "msg_out_1" } } },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});
		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "bot_reply_1" },
			message: { conversation: "Dinner is Paneer Pulao and Dal" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const envelope = parseJsonResult<EvidenceEnvelope>(await replyPromise);
		expect(envelope).toMatchObject({
			success: true,
			replyText: "Dinner is Paneer Pulao and Dal",
			reaction: "🍛",
			sentMessageId: "msg_out_1",
			replyMessageId: "bot_reply_1",
		});

		const groupRecent = parseJsonResult<RecentMessagesEnvelope>(
			await client.callTool({
				name: "get_recent_messages",
				arguments: { target: "group" },
			}),
		);
		expect(groupRecent.count).toBe(1);
		expect(groupRecent.messages[0].messageId).toBe("existing_group_1");
		expect(buffer.getMessages("bot@s.whatsapp.net")).toHaveLength(1);
	});

	it("executes group announcement, recent message retrieval, and drain_inbox cycle over MCP", async () => {
		const { client, awaiter, sendMessage } = await createE2EHarness();

		const postRes = parseJsonResult<{
			success: boolean;
			sentMessageId: string;
			targetGroupJid: string;
		}>(
			await client.callTool({
				name: "post_announcement_to_group",
				arguments: { text: "Lunch delayed by 15 mins" },
			}),
		);
		expect(postRes).toMatchObject({
			success: true,
			sentMessageId: "msg_group_1",
			targetGroupJid: "group@g.us",
		});
		expect(sendMessage).toHaveBeenCalledWith("group@g.us", {
			text: "Lunch delayed by 15 mins",
		});

		awaiter.handleIncomingMessage({
			key: { remoteJid: "group@g.us", fromMe: false, id: "grp_in_1" },
			message: { conversation: "Confirmed: Lunch at 1:15pm" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const recent = parseJsonResult<RecentMessagesEnvelope>(
			await client.callTool({
				name: "get_recent_messages",
				arguments: { target: "group", limit: 5 },
			}),
		);
		expect(recent.count).toBe(1);
		expect(recent.messages[0].text).toBe("Confirmed: Lunch at 1:15pm");

		const drained = parseJsonResult<{ success: boolean; drainedCount: number }>(
			await client.callTool({ name: "drain_inbox", arguments: {} }),
		);
		expect(drained).toMatchObject({ success: true, drainedCount: 1 });
	});
});
