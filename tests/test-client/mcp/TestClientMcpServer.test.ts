import { describe, it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory";
import type { TestClientConfig } from "../../../src/test-client/config/TestClientConfig";
import { TestClientMcpServer } from "../../../src/test-client/mcp/TestClientMcpServer";
import type { RecentMessagesEnvelope } from "../../../src/test-client/mcp/ToolExecutor";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";
import {
	ReplyTimeoutError,
	type EvidenceEnvelope,
	type TestMessageAwaiter,
} from "../../../src/test-client/messaging/TestMessageAwaiter";
import type { TestMessageSender } from "../../../src/test-client/messaging/TestMessageSender";
import type {
	ConnectionStatus,
	TestClientSocketManager,
} from "../../../src/test-client/socket/TestClientSocketManager";

interface ToolCallResult {
	isError?: boolean;
	content: Array<{ type: string; text?: string }>;
}

function parseToolJson<T>(result: unknown): { isError: boolean; data: T } {
	const typed = result as ToolCallResult;
	const firstText = typed.content.find((part) => part.type === "text")?.text ?? "{}";
	return {
		isError: Boolean(typed.isError),
		data: JSON.parse(firstText) as T,
	};
}

describe("TestClientMcpServer", () => {
	let activeServer: TestClientMcpServer | null = null;
	let activeClient: Client | null = null;

	afterEach(async () => {
		await activeClient?.close().catch(() => {});
		await activeServer?.stop().catch(() => {});
		activeClient = null;
		activeServer = null;
	});

	async function setupMcpHarness(overrides?: {
		testGroupJid?: string | null;
		awaitReplyImpl?: TestMessageAwaiter["awaitReply"];
		postAnnouncementImpl?: TestMessageSender["postGroupAnnouncement"];
	}) {
		const config: TestClientConfig = {
			authDir: "/tmp/auth",
			logFile: "/tmp/test.log",
			botJid: "bot@s.whatsapp.net",
			testGroupJid:
				overrides && "testGroupJid" in overrides ? (overrides.testGroupJid ?? null) : "group@g.us",
			logLevel: "silent",
		};

		const status: ConnectionStatus = {
			isConnected: true,
			phoneNumber: "919999999999",
			targetBotJid: config.botJid,
			targetGroupJid: config.testGroupJid,
			authDir: config.authDir,
			logFile: config.logFile,
			uptimeSeconds: 42,
		};

		const socketMgr = {
			getStatus: vi.fn().mockReturnValue(status),
		} as unknown as TestClientSocketManager;

		const sendDirectMessage = vi.fn().mockResolvedValue({
			success: true,
			sentMessageId: "s1",
			sentTimestamp: "2026-01-01T00:00:00.000Z",
		});
		const postGroupAnnouncement = vi.fn(
			overrides?.postAnnouncementImpl ??
				(async () => ({
					success: true as const,
					sentMessageId: "g1",
					sentTimestamp: "2026-01-01T00:00:00.000Z",
					targetGroupJid: "group@g.us",
					hasMedia: false,
				})),
		);
		const sender = {
			sendDirectMessage,
			postGroupAnnouncement,
		} as unknown as TestMessageSender;

		const defaultEnvelope: EvidenceEnvelope = {
			success: true,
			replyText: "Bot reply",
			durationMs: 120,
			sentTimestamp: "2026-01-01T00:00:00.000Z",
			receivedTimestamp: "2026-01-01T00:00:00.120Z",
			sentMessageId: "s1",
			replyMessageId: "r1",
			rawMessage: {},
		};
		const awaitReply = vi.fn(
			overrides?.awaitReplyImpl ??
				(async (_opts, dispatch) => {
					if (dispatch) {
						await dispatch();
					}
					return defaultEnvelope;
				}),
		);
		const awaiter = { awaitReply } as unknown as TestMessageAwaiter;

		const buffer = new RecentMessagesBuffer(50);
		const server = new TestClientMcpServer(socketMgr, sender, awaiter, buffer, config);
		const client = new Client({ name: "test-client", version: "1.0.0" });
		const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

		await Promise.all([server.start(serverTransport), client.connect(clientTransport)]);
		activeServer = server;
		activeClient = client;

		return {
			client,
			buffer,
			sendDirectMessage,
			postGroupAnnouncement,
			awaitReply,
		};
	}

	it("registers all 5 expected domain tools over MCP", async () => {
		const { client } = await setupMcpHarness();
		const { tools } = await client.listTools();
		const toolNames = tools.map((t) => t.name);

		expect(toolNames).toEqual(
			expect.arrayContaining([
				"chat_with_bot",
				"post_announcement_to_group",
				"get_recent_messages",
				"get_connection_status",
				"drain_inbox",
			]),
		);
		expect(tools).toHaveLength(5);
	});

	it("executes get_connection_status and drain_inbox tools", async () => {
		const { client, buffer } = await setupMcpHarness();
		buffer.push({
			messageId: "m1",
			remoteJid: "bot@s.whatsapp.net",
			text: "hi",
			timestamp: "2026-01-01T00:00:00Z",
			hasMedia: false,
		});

		const statusRes = parseToolJson<ConnectionStatus>(
			await client.callTool({ name: "get_connection_status", arguments: {} }),
		);
		expect(statusRes.isError).toBe(false);
		expect(statusRes.data.isConnected).toBe(true);
		expect(statusRes.data.phoneNumber).toBe("919999999999");

		const drainRes = parseToolJson<{ success: boolean; drainedCount: number; timestamp: string }>(
			await client.callTool({ name: "drain_inbox", arguments: {} }),
		);
		expect(drainRes.isError).toBe(false);
		expect(drainRes.data.success).toBe(true);
		expect(drainRes.data.drainedCount).toBe(1);
		expect(drainRes.data.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});

	it("retrieves recent messages and errors cleanly when group is requested without testGroupJid", async () => {
		const { client, buffer } = await setupMcpHarness();
		buffer.push({
			messageId: "m1",
			remoteJid: "group@g.us",
			text: "msg1",
			timestamp: "2026-11-21T10:00:00Z",
			hasMedia: false,
		});

		const groupRes = parseToolJson<RecentMessagesEnvelope>(
			await client.callTool({
				name: "get_recent_messages",
				arguments: { target: "group", limit: 10 },
			}),
		);
		expect(groupRes.isError).toBe(false);
		expect(groupRes.data).toEqual({
			target: "group",
			targetJid: "group@g.us",
			count: 1,
			messages: [
				{
					messageId: "m1",
					timestamp: "2026-11-21T10:00:00Z",
					text: "msg1",
					hasMedia: false,
				},
			],
		});

		await activeClient?.close();
		await activeServer?.stop();
		const unconfigured = await setupMcpHarness({ testGroupJid: null });
		const missingGroupRes = parseToolJson<{ error: string }>(
			await unconfigured.client.callTool({
				name: "get_recent_messages",
				arguments: { target: "group" },
			}),
		);
		expect(missingGroupRes.isError).toBe(true);
		expect(missingGroupRes.data.error).toContain("MISSING_CONFIG");
	});

	it("executes chat_with_bot scoping drain to botJid and formats ReplyTimeoutError", async () => {
		const { client, buffer, sendDirectMessage } = await setupMcpHarness();
		buffer.push({
			messageId: "bot-old",
			remoteJid: "bot@s.whatsapp.net",
			text: "old bot reply",
			timestamp: "2026-01-01T00:00:00Z",
			hasMedia: false,
		});
		buffer.push({
			messageId: "grp-keep",
			remoteJid: "group@g.us",
			text: "announcement",
			timestamp: "2026-01-01T00:00:01Z",
			hasMedia: false,
		});

		const chatRes = parseToolJson<EvidenceEnvelope>(
			await client.callTool({
				name: "chat_with_bot",
				arguments: { message: "Menu?", timeoutMs: 2_000 },
			}),
		);
		expect(chatRes.isError).toBe(false);
		expect(chatRes.data.replyText).toBe("Bot reply");
		expect(sendDirectMessage).toHaveBeenCalledWith("Menu?");
		expect(buffer.getMessages("bot@s.whatsapp.net")).toEqual([]);
		expect(buffer.getMessages("group@g.us")).toHaveLength(1);

		await activeClient?.close();
		await activeServer?.stop();
		const timeoutHarness = await setupMcpHarness({
			awaitReplyImpl: async () => {
				throw new ReplyTimeoutError(1_500, 1_502, "sent_timeout_1");
			},
		});
		const timeoutRes = parseToolJson<{
			success: boolean;
			error: string;
			message: string;
			durationMs: number;
			sentMessageId: string;
		}>(
			await timeoutHarness.client.callTool({
				name: "chat_with_bot",
				arguments: { message: "Hello" },
			}),
		);
		expect(timeoutRes.isError).toBe(true);
		expect(timeoutRes.data).toMatchObject({
			success: false,
			error: "TIMEOUT",
			durationMs: 1_502,
			sentMessageId: "sent_timeout_1",
		});
	});

	it("executes post_announcement_to_group and formats generic tool errors", async () => {
		const { client, postGroupAnnouncement } = await setupMcpHarness();
		const okRes = parseToolJson<{ sentMessageId: string }>(
			await client.callTool({
				name: "post_announcement_to_group",
				arguments: { text: "Dinner ready" },
			}),
		);
		expect(okRes.isError).toBe(false);
		expect(okRes.data.sentMessageId).toBe("g1");
		expect(postGroupAnnouncement).toHaveBeenCalledWith({
			text: "Dinner ready",
			mediaPath: undefined,
		});

		await activeClient?.close();
		await activeServer?.stop();
		const failHarness = await setupMcpHarness({
			postAnnouncementImpl: async () => {
				throw new Error("INVALID_PAYLOAD: At least text or mediaPath must be provided");
			},
		});
		const errRes = parseToolJson<{ error: string }>(
			await failHarness.client.callTool({
				name: "post_announcement_to_group",
				arguments: {},
			}),
		);
		expect(errRes.isError).toBe(true);
		expect(errRes.data.error).toContain("INVALID_PAYLOAD");
	});

	it("rejects invalid tool inputs at the MCP Zod schema boundary", async () => {
		const { client, sendDirectMessage } = await setupMcpHarness();

		const blankMsgRes = await client.callTool({
			name: "chat_with_bot",
			arguments: { message: "   " },
		});
		expect(blankMsgRes.isError).toBe(true);

		const badTimeoutRes = await client.callTool({
			name: "chat_with_bot",
			arguments: { message: "hi", timeoutMs: -10 },
		});
		expect(badTimeoutRes.isError).toBe(true);

		const badLimitRes = await client.callTool({
			name: "get_recent_messages",
			arguments: { limit: 0 },
		});
		expect(badLimitRes.isError).toBe(true);

		expect(sendDirectMessage).not.toHaveBeenCalled();
	});
});
