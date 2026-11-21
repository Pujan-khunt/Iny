import { Server } from "@modelcontextprotocol/sdk/server/index";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
	Tool,
} from "@modelcontextprotocol/sdk/types";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestClientConfigValues } from "../config/TestClientConfig";

const TEST_CLIENT_TOOLS: Tool[] = [
	{
		name: "chat_with_bot",
		description: "Send direct message to the Iny bot and await its conversational response.",
		inputSchema: {
			type: "object",
			properties: {
				message: { type: "string", description: "Message text" },
				timeoutMs: { type: "number", description: "Timeout in ms" },
			},
			required: ["message"],
		},
	},
	{
		name: "post_announcement_to_group",
		description:
			"Broadcast an announcement or menu attachment (image/PDF) to the test Food Announcements group.",
		inputSchema: {
			type: "object",
			properties: {
				text: { type: "string", description: "Announcement text or media caption" },
				mediaPath: { type: "string", description: "Path to image or PDF file" },
			},
		},
	},
	{
		name: "get_recent_messages",
		description: "Retrieve recent incoming messages from bot or group.",
		inputSchema: {
			type: "object",
			properties: {
				target: { type: "string", enum: ["bot", "group"] },
				limit: { type: "number" },
			},
		},
	},
	{
		name: "get_connection_status",
		description: "Check WhatsApp test client connectivity and configuration.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "drain_inbox",
		description: "Flush buffered incoming messages to establish a clean test slate.",
		inputSchema: { type: "object", properties: {} },
	},
];

export class TestClientMcpServer {
	private readonly server: Server;

	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly sender: TestMessageSender,
		private readonly awaiter: TestMessageAwaiter,
		private readonly buffer: RecentMessagesBuffer,
		private readonly config: TestClientConfigValues,
	) {
		this.server = new Server(
			{ name: "iny-whatsapp-tester", version: "1.0.0" },
			{ capabilities: { tools: {} } },
		);
		this.setupHandlers();
	}

	public listTools(): Tool[] {
		return TEST_CLIENT_TOOLS;
	}

	private setupHandlers(): void {
		this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: this.listTools(),
		}));

		this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
			const { name, arguments: args } = request.params;
			try {
				const result = await this.executeTool(name, args || {});
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				const message = err instanceof Error ? err.message : String(err);
				return {
					isError: true,
					content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
				};
			}
		});
	}

	public async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
		if (name === "chat_with_bot") {
			return this.executeChatWithBot(args);
		}
		if (name === "post_announcement_to_group") {
			return this.executePostAnnouncement(args);
		}
		if (name === "get_recent_messages") {
			return this.executeGetRecentMessages(args);
		}
		if (name === "get_connection_status") {
			return this.socketManager.getStatus();
		}
		if (name === "drain_inbox") {
			return { success: true, drainedCount: this.buffer.drain() };
		}
		throw new Error(`UNKNOWN_TOOL: ${name}`);
	}

	private async executeChatWithBot(args: Record<string, unknown>): Promise<unknown> {
		const sent = await this.sender.sendDirectMessage(String(args.message || ""));
		return this.awaiter.awaitReply({
			sentMessageId: sent.sentMessageId,
			sentTimestamp: new Date(sent.sentTimestamp),
			timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
		});
	}

	private async executePostAnnouncement(args: Record<string, unknown>): Promise<unknown> {
		return this.sender.postGroupAnnouncement({
			text: typeof args.text === "string" ? args.text : undefined,
			mediaPath: typeof args.mediaPath === "string" ? args.mediaPath : undefined,
		});
	}

	private executeGetRecentMessages(args: Record<string, unknown>): unknown {
		const jid = args.target === "group" ? this.config.testGroupJid : this.config.botJid;
		const limit = typeof args.limit === "number" ? args.limit : 5;
		return this.buffer.getMessages(jid, limit);
	}

	public async start(): Promise<void> {
		const transport = new StdioServerTransport();
		await this.server.connect(transport);
	}
}
