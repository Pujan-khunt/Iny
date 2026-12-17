/**
 * Registers the five domain-locked WhatsApp test client MCP tools with Zod input schemas
 * and structured JSON / error envelopes.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { z } from "zod";
import { ReplyTimeoutError } from "../messaging/TestMessageAwaiter";
import { ToolExecutor } from "./ToolExecutor";

interface ToolTextResponse {
	[key: string]: unknown;
	readonly isError?: boolean;
	readonly content: Array<{ type: "text"; text: string }>;
}

function formatToolError(err: unknown): ToolTextResponse {
	if (err instanceof ReplyTimeoutError) {
		const payload = {
			success: false,
			error: "TIMEOUT",
			message: err.message,
			durationMs: err.durationMs,
			sentMessageId: err.sentMessageId,
		};
		return {
			isError: true,
			content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
		};
	}

	const message = err instanceof Error ? err.message : String(err);
	return {
		isError: true,
		content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
	};
}

async function runToolHandler(
	handler: () => Promise<unknown> | unknown,
): Promise<ToolTextResponse> {
	try {
		const result = await handler();
		return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
	} catch (err: unknown) {
		return formatToolError(err);
	}
}

/** Registers all test client tools on the given `McpServer`. */
export function registerTestClientTools(server: McpServer, executor: ToolExecutor): void {
	server.registerTool(
		"chat_with_bot",
		{
			description: "Send direct message to the Iny bot and await its conversational response.",
			inputSchema: {
				message: z.string().trim().min(1).describe("Message text"),
				timeoutMs: z.number().int().positive().optional().describe("Timeout in milliseconds"),
			},
		},
		(args) => runToolHandler(() => executor.executeChatWithBot(args)),
	);

	server.registerTool(
		"post_announcement_to_group",
		{
			description:
				"Broadcast an announcement or menu attachment (image/PDF) to the test Food Announcements group.",
			inputSchema: {
				text: z.string().optional().describe("Announcement text or media caption"),
				mediaPath: z.string().optional().describe("Path to image or PDF file"),
			},
		},
		(args) => runToolHandler(() => executor.executePostAnnouncement(args)),
	);

	server.registerTool(
		"get_recent_messages",
		{
			description: "Retrieve recent incoming messages from bot or group.",
			inputSchema: {
				target: z.enum(["bot", "group"]).optional().describe("Target source: bot or group"),
				limit: z
					.number()
					.int()
					.positive()
					.optional()
					.describe("Maximum number of messages to return (up to buffer capacity)"),
			},
		},
		(args) => runToolHandler(() => executor.executeGetRecentMessages(args)),
	);

	server.registerTool(
		"get_connection_status",
		{
			description: "Check WhatsApp test client connectivity and configuration.",
		},
		() => runToolHandler(() => executor.executeGetConnectionStatus()),
	);

	server.registerTool(
		"drain_inbox",
		{
			description: "Flush buffered incoming messages to establish a clean test slate.",
		},
		() => runToolHandler(() => executor.executeDrainInbox()),
	);
}
