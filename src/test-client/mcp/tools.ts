import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { z } from "zod";
import { ToolExecutor } from "./ToolExecutor";

interface TimeoutErrorMeta extends Error {
	durationMs?: number;
	sentMessageId?: string;
}

function formatToolError(err: unknown): {
	isError: true;
	content: Array<{ type: "text"; text: string }>;
} {
	if (err instanceof Error && err.message.startsWith("TIMEOUT")) {
		const meta = err as TimeoutErrorMeta;
		const payload = {
			success: false,
			error: "TIMEOUT",
			message: err.message,
			durationMs: meta.durationMs ?? 0,
			sentMessageId: meta.sentMessageId ?? "",
		};
		return { isError: true, content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
	}
	const message = err instanceof Error ? err.message : String(err);
	return {
		isError: true,
		content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
	};
}

/**
 * Registers conversational and group announcement tools.
 */
function registerActionTools(server: McpServer, executor: ToolExecutor): void {
	server.tool(
		"chat_with_bot",
		"Send direct message to the Iny bot and await its conversational response.",
		{
			message: z.string().describe("Message text"),
			timeoutMs: z.number().optional().describe("Timeout in milliseconds"),
		},
		async (args) => {
			try {
				const result = await executor.executeChatWithBot(args);
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				return formatToolError(err);
			}
		},
	);

	server.tool(
		"post_announcement_to_group",
		"Broadcast an announcement or menu attachment (image/PDF) to the test Food Announcements group.",
		{
			text: z.string().optional().describe("Announcement text or media caption"),
			mediaPath: z.string().optional().describe("Path to image or PDF file"),
		},
		async (args) => {
			try {
				const result = await executor.executePostAnnouncement(args);
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				return formatToolError(err);
			}
		},
	);
}

/**
 * Registers inspection tools for checking recent message buffers.
 */
function registerInspectionTools(server: McpServer, executor: ToolExecutor): void {
	server.tool(
		"get_recent_messages",
		"Retrieve recent incoming messages from bot or group.",
		{
			target: z.enum(["bot", "group"]).optional().describe("Target source: bot or group"),
			limit: z.number().optional().describe("Maximum number of messages to return (up to 50)"),
		},
		async (args) => {
			try {
				const result = executor.executeGetRecentMessages(args);
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				return formatToolError(err);
			}
		},
	);
}

/**
 * Registers maintenance tools for checking connection and resetting state.
 */
function registerMaintenanceTools(server: McpServer, executor: ToolExecutor): void {
	server.tool(
		"get_connection_status",
		"Check WhatsApp test client connectivity and configuration.",
		{},
		async () => {
			try {
				const result = executor.executeGetConnectionStatus();
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				return formatToolError(err);
			}
		},
	);

	server.tool(
		"drain_inbox",
		"Flush buffered incoming messages to establish a clean test slate.",
		{},
		async () => {
			try {
				const result = executor.executeDrainInbox();
				return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
			} catch (err: unknown) {
				return formatToolError(err);
			}
		},
	);
}

/**
 * Registers domain-locked test client tools on the McpServer instance.
 *
 * @param server Target McpServer instance.
 * @param executor Tool execution orchestrator.
 */
export function registerTestClientTools(server: McpServer, executor: ToolExecutor): void {
	registerActionTools(server, executor);
	registerInspectionTools(server, executor);
	registerMaintenanceTools(server, executor);
}
