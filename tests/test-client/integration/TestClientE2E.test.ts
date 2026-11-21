import { describe, it, expect, vi } from "vitest";
import { TestClientMcpServer } from "../../../src/test-client/mcp/TestClientMcpServer";
import { RecentMessagesBuffer } from "../../../src/test-client/messaging/RecentMessagesBuffer";
import {
	TestMessageAwaiter,
	EvidenceEnvelope,
} from "../../../src/test-client/messaging/TestMessageAwaiter";
import { TestMessageSender } from "../../../src/test-client/messaging/TestMessageSender";

describe("TestClient End-to-End Workflow", () => {
	it("executes full chat_with_bot cycle through MCP server handlers", async () => {
		const mockSocket: any = {
			sendMessage: vi.fn().mockResolvedValue({ key: { id: "msg_out_1" } }),
		};
		const mockSocketMgr: any = {
			getSocket: () => mockSocket,
			getStatus: () => ({ isConnected: true }),
			hasCredentials: () => true,
		};
		const buffer = new RecentMessagesBuffer();
		const awaiter = new TestMessageAwaiter("bot@s.whatsapp.net", buffer);
		const sender = new TestMessageSender(mockSocketMgr, "bot@s.whatsapp.net", "group@g.us");
		const config: any = { botJid: "bot@s.whatsapp.net", testGroupJid: "group@g.us" };

		const server = new TestClientMcpServer(mockSocketMgr, sender, awaiter, buffer, config);

		const replyPromise = server.executeTool("chat_with_bot", {
			message: "What is for dinner?",
			timeoutMs: 2000,
		});

		await new Promise((r) => setTimeout(r, 10));

		awaiter.handleIncomingMessage({
			key: { remoteJid: "bot@s.whatsapp.net", fromMe: false, id: "bot_reply_1" },
			message: { conversation: "Dinner is Paneer Pulao and Dal" },
			messageTimestamp: Math.floor(Date.now() / 1000),
		});

		const res = (await replyPromise) as EvidenceEnvelope;
		expect(res.success).toBe(true);
		expect(res.replyText).toBe("Dinner is Paneer Pulao and Dal");
		expect(res.sentMessageId).toBe("msg_out_1");
		expect(res.replyMessageId).toBe("bot_reply_1");
	});
});
