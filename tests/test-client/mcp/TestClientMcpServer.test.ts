import { describe, it, expect, vi } from "vitest";
import { TestClientMcpServer } from "../../../src/test-client/mcp/TestClientMcpServer";
import { ConnectionStatus } from "../../../src/test-client/socket/TestClientSocketManager";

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
		getMessages: vi.fn().mockReturnValue([{ text: "msg1" }]),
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

	it("executes drain_inbox tool correctly", async () => {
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
		};
		expect(res.success).toBe(true);
		expect(res.drainedCount).toBe(3);
	});
});
