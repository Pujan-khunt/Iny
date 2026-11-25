import { describe, it, expect, vi } from "vitest";
import { TestClientMcpServer } from "../../../src/test-client/mcp/TestClientMcpServer";
import { ConnectionStatus } from "../../../src/test-client/socket/types";
import { RecentMessagesEnvelope } from "../../../src/test-client/messaging/RecentMessagesBuffer";

describe("TestClientMcpServer", () => {
	const mockSocketMgr: any = {
		getStatus: vi.fn().mockReturnValue({ isConnected: true }),
		hasCredentials: () => true,
	};
	const mockSender: any = {
		sendDirectMessage: vi
			.fn()
			.mockResolvedValue({ sentMessageId: "s1", sentTimestamp: new Date().toISOString() }),
		postGroupAnnouncement: vi.fn().mockResolvedValue({ success: true, sentMessageId: "g1" }),
	};
	const mockAwaiter: any = {
		awaitReply: vi.fn().mockResolvedValue({ success: true, replyText: "Bot reply" }),
	};
	const mockBuffer: any = {
		drain: vi.fn().mockReturnValue(3),
		getMessages: vi.fn().mockReturnValue([
			{
				messageId: "m1",
				remoteJid: "bot@s.whatsapp.net",
				text: "msg1",
				timestamp: "2026-11-21T10:00:00Z",
				hasMedia: false,
			},
		]),
	};
	const mockConfig: any = { botJid: "bot@s.whatsapp.net", testGroupJid: "group@g.us" };

	it("registers all 5 expected domain tools", () => {
		const server = new TestClientMcpServer(
			mockSocketMgr,
			mockSender,
			mockAwaiter,
			mockBuffer,
			mockConfig,
		);
		const tools = server.listTools();
		const toolNames = tools.map((t) => t.name);

		expect(toolNames).toContain("chat_with_bot");
		expect(toolNames).toContain("post_announcement_to_group");
		expect(toolNames).toContain("get_recent_messages");
		expect(toolNames).toContain("get_connection_status");
		expect(toolNames).toContain("drain_inbox");
	});

	it("executes get_connection_status tool correctly", async () => {
		const server = new TestClientMcpServer(
			mockSocketMgr,
			mockSender,
			mockAwaiter,
			mockBuffer,
			mockConfig,
		);
		const res = (await server.executeTool("get_connection_status", {})) as ConnectionStatus;
		expect(res.isConnected).toBe(true);
	});

	it("executes drain_inbox tool correctly with timestamp", async () => {
		const server = new TestClientMcpServer(
			mockSocketMgr,
			mockSender,
			mockAwaiter,
			mockBuffer,
			mockConfig,
		);
		const res = (await server.executeTool("drain_inbox", {})) as {
			success: boolean;
			drainedCount: number;
			timestamp: string;
		};
		expect(res.success).toBe(true);
		expect(res.drainedCount).toBe(3);
		expect(typeof res.timestamp).toBe("string");
	});

	it("executes get_recent_messages tool returning spec envelope", async () => {
		const server = new TestClientMcpServer(
			mockSocketMgr,
			mockSender,
			mockAwaiter,
			mockBuffer,
			mockConfig,
		);
		const res = (await server.executeTool("get_recent_messages", {
			target: "group",
			limit: 10,
		})) as RecentMessagesEnvelope;
		expect(res.target).toBe("group");
		expect(res.targetJid).toBe("group@g.us");
		expect(res.count).toBe(1);
		expect(res.messages[0].messageId).toBe("m1");
		expect(res.messages[0].text).toBe("msg1");
	});
});
