/**
 * Orchestrates the five domain-locked WhatsApp test client MCP tool operations
 * across `TestClientSocketManager`, `TestMessageSender`, `TestMessageAwaiter`, and `RecentMessagesBuffer`.
 */

import type { TestClientConfig } from "../config/TestClientConfig";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestMessageAwaiter, type EvidenceEnvelope } from "../messaging/TestMessageAwaiter";
import { TestMessageSender, type PostAnnouncementResult } from "../messaging/TestMessageSender";
import type { ConnectionStatus, TestClientSocketManager } from "../socket/TestClientSocketManager";

export interface RecentMessageItem {
	readonly messageId: string;
	readonly timestamp: string;
	readonly text: string;
	readonly hasMedia: boolean;
}

export interface RecentMessagesEnvelope {
	readonly target: "bot" | "group";
	readonly targetJid: string;
	readonly count: number;
	readonly messages: readonly RecentMessageItem[];
}

export interface DrainInboxResult {
	readonly success: true;
	readonly drainedCount: number;
	readonly timestamp: string;
}

/** Executes domain-locked test client operations invoked by MCP tool handlers. */
export class ToolExecutor {
	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly sender: TestMessageSender,
		private readonly awaiter: TestMessageAwaiter,
		private readonly buffer: RecentMessagesBuffer,
		private readonly config: TestClientConfig,
	) {}

	/** Clears prior bot replies, sends a direct message to `botJid`, and awaits the bot response. */
	public async executeChatWithBot(args: {
		message: string;
		timeoutMs?: number;
	}): Promise<EvidenceEnvelope> {
		// Scope the drain to botJid so buffered testGroupJid announcements remain intact.
		this.buffer.drain(this.config.botJid);
		return this.awaiter.awaitReply(
			{ sentMessageId: "", sentTimestamp: new Date(), timeoutMs: args.timeoutMs },
			() => this.sender.sendDirectMessage(args.message),
		);
	}

	/** Broadcasts a text announcement or media attachment to `testGroupJid`. */
	public async executePostAnnouncement(args: {
		text?: string;
		mediaPath?: string;
	}): Promise<PostAnnouncementResult> {
		return this.sender.postGroupAnnouncement({
			text: args.text,
			mediaPath: args.mediaPath,
		});
	}

	/** Retrieves recent incoming messages from `botJid` or `testGroupJid` up to buffer capacity. */
	public executeGetRecentMessages(args: {
		target?: "bot" | "group";
		limit?: number;
	}): RecentMessagesEnvelope {
		let target: "bot" | "group" = "bot";
		let jid = this.config.botJid;
		if (args.target === "group") {
			if (this.config.testGroupJid === null) {
				throw new Error("MISSING_CONFIG: INY_TEST_GROUP_JID is not configured");
			}
			target = "group";
			jid = this.config.testGroupJid;
		}

		const capacity = this.buffer.maxCapacity;
		const limit =
			typeof args.limit === "number" ? Math.min(Math.max(args.limit, 1), capacity) : capacity;
		const rawMessages = this.buffer.getMessages(jid, limit);
		const messages = rawMessages.map((m) => ({
			messageId: m.messageId,
			timestamp: m.timestamp,
			text: m.text,
			hasMedia: m.hasMedia,
		}));
		return {
			target,
			targetJid: jid,
			count: messages.length,
			messages,
		};
	}

	/** Returns current WhatsApp socket connectivity and target configuration metadata. */
	public executeGetConnectionStatus(): ConnectionStatus {
		return this.socketManager.getStatus();
	}

	/** Clears all buffered incoming messages across both bot and group targets. */
	public executeDrainInbox(): DrainInboxResult {
		return {
			success: true,
			drainedCount: this.buffer.drain(),
			timestamp: new Date().toISOString(),
		};
	}
}
