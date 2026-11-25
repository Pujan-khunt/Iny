import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestClientConfigValues } from "../config/TestClientConfig";

/**
 * Executes domain tool requests and formats responses according to spec contracts.
 */
export class ToolExecutor {
	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly sender: TestMessageSender,
		private readonly awaiter: TestMessageAwaiter,
		private readonly buffer: RecentMessagesBuffer,
		private readonly config: TestClientConfigValues,
	) {}

	private readonly dispatchMap: Record<
		string,
		(args: Record<string, unknown>) => Promise<unknown> | unknown
	> = {
		chat_with_bot: (args) =>
			this.executeChatWithBot({
				message: String(args.message || ""),
				timeoutMs: typeof args.timeoutMs === "number" ? args.timeoutMs : undefined,
			}),
		post_announcement_to_group: (args) =>
			this.executePostAnnouncement({
				text: typeof args.text === "string" ? args.text : undefined,
				mediaPath: typeof args.mediaPath === "string" ? args.mediaPath : undefined,
			}),
		get_recent_messages: (args) =>
			this.executeGetRecentMessages({
				target: args.target === "group" ? "group" : "bot",
				limit: typeof args.limit === "number" ? args.limit : undefined,
			}),
		get_connection_status: () => this.executeGetConnectionStatus(),
		drain_inbox: () => this.executeDrainInbox(),
	};

	/**
	 * Dispatches tool execution by name.
	 *
	 * @param name MCP tool identifier.
	 * @param args Tool input arguments.
	 * @returns Resulting JSON-serializable output payload.
	 */
	public async execute(name: string, args: Record<string, unknown>): Promise<unknown> {
		const handler = this.dispatchMap[name];
		if (!handler) throw new Error(`UNKNOWN_TOOL: ${name}`);
		return handler(args);
	}

	/**
	 * Sends direct message to bot and awaits response.
	 */
	public async executeChatWithBot(args: { message: string; timeoutMs?: number }): Promise<unknown> {
		this.buffer.drain();
		return this.awaiter.awaitReply(
			{ sentMessageId: "", sentTimestamp: new Date(), timeoutMs: args.timeoutMs },
			() => this.sender.sendDirectMessage(args.message),
		);
	}

	/**
	 * Posts broadcast announcement or media attachment to test group.
	 */
	public async executePostAnnouncement(args: {
		text?: string;
		mediaPath?: string;
	}): Promise<unknown> {
		return this.sender.postGroupAnnouncement({
			text: args.text,
			mediaPath: args.mediaPath,
		});
	}

	/**
	 * Retrieves recent incoming messages from bot or test group.
	 */
	public executeGetRecentMessages(args: { target?: "bot" | "group"; limit?: number }): unknown {
		const isGroup = args.target === "group";
		const jid = isGroup ? this.config.testGroupJid : this.config.botJid;
		const capacity = 50;
		const limit =
			typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), capacity) : capacity;
		const rawMessages = this.buffer.getMessages(jid, limit);
		const messages = rawMessages.map((m) => ({
			messageId: m.messageId,
			timestamp: m.timestamp,
			text: m.text,
			hasMedia: m.hasMedia,
			reaction: m.reaction,
		}));
		return {
			target: isGroup ? "group" : "bot",
			targetJid: jid,
			count: messages.length,
			messages,
		};
	}

	/**
	 * Returns current connection and operational status metadata.
	 */
	public executeGetConnectionStatus(): unknown {
		return this.socketManager.getStatus();
	}

	/**
	 * Clears buffered incoming messages.
	 */
	public executeDrainInbox(): unknown {
		return {
			success: true,
			drainedCount: this.buffer.drain(),
			timestamp: new Date().toISOString(),
		};
	}
}
