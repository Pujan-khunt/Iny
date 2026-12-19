/**
 * Composition root and MCP stdio server for the `iny-whatsapp-tester` plugin.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio";
import pino from "pino";
import { z } from "zod";
import { suppressLibsignalLogs } from "../../../../src/adapters/outbound/whatsapp/suppressLibsignalLogs";
import { loadConfig } from "./config";
import { MAX_BUFFER_CAPACITY, ReplyTimeoutError, WhatsAppTestClient } from "./whatsapp";

// Redirect console.log/info to stderr BEFORE suppressLibsignalLogs() so stdout stays pure JSON-RPC.
console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);
suppressLibsignalLogs();

interface ToolTextResponse {
	[key: string]: unknown;
	readonly isError?: boolean;
	readonly content: Array<{ type: "text"; text: string }>;
}

function formatError(err: unknown): ToolTextResponse {
	if (err instanceof ReplyTimeoutError) {
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: JSON.stringify(
						{
							success: false,
							error: "TIMEOUT",
							message: err.message,
							durationMs: err.durationMs,
							sentMessageId: err.sentMessageId,
						},
						null,
						2,
					),
				},
			],
		};
	}

	const message = err instanceof Error ? err.message : String(err);
	return {
		isError: true,
		content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
	};
}

async function runTool(handler: () => Promise<unknown> | unknown): Promise<ToolTextResponse> {
	try {
		const result = await handler();
		return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
	} catch (err) {
		return formatError(err);
	}
}

async function main(): Promise<void> {
	const config = loadConfig();
	const logger = pino(
		{ level: config.logLevel, timestamp: pino.stdTimeFunctions.isoTime },
		pino.destination({ dest: config.logFile, sync: true, mkdir: true }),
	);
	const client = new WhatsAppTestClient(config, logger);
	const server = new McpServer({ name: "iny-whatsapp-tester", version: "1.0.0" });

	server.registerTool(
		"chat_with_bot",
		{
			description: "Send direct message to the Iny bot and await its conversational response.",
			inputSchema: {
				message: z.string().trim().min(1).describe("Message text"),
				timeoutMs: z
					.number()
					.int()
					.min(1_000)
					.max(300_000)
					.describe("Timeout in milliseconds (1000-300000; typical: 30000-60000)"),
			},
		},
		(args) => runTool(() => client.chatWithBot(args.message, args.timeoutMs)),
	);

	server.registerTool(
		"post_announcement_to_food_announcements_group",
		{
			description:
				"Broadcast an announcement or menu attachment (image/PDF) to the test Food Announcements group. Requires at least text or mediaPath.",
			inputSchema: z
				.object({
					text: z.string().trim().min(1).optional().describe("Announcement text or media caption"),
					mediaPath: z.string().trim().min(1).optional().describe("Path to image or PDF file"),
				})
				.refine((data) => Boolean(data.text || data.mediaPath), {
					message: "At least text or mediaPath must be provided",
				}),
		},
		(args) => runTool(() => client.postGroupAnnouncement(args)),
	);

	server.registerTool(
		"get_recent_messages",
		{
			description: "Retrieve recent incoming messages from bot or the Food Announcements group.",
			inputSchema: {
				target: z
					.enum(["bot", "food_announcements_group"])
					.describe("Target source: bot or food_announcements_group"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(MAX_BUFFER_CAPACITY)
					.describe(`Maximum number of messages to return (1-${MAX_BUFFER_CAPACITY})`),
			},
		},
		(args) => runTool(() => client.getRecentMessages(args.target, args.limit)),
	);

	server.registerTool(
		"get_connection_status",
		{
			description: "Check WhatsApp test client connectivity and configuration.",
		},
		() => runTool(() => client.getStatus()),
	);

	server.registerTool(
		"drain_inbox",
		{
			description: "Flush buffered incoming messages to establish a clean test slate.",
		},
		() => runTool(() => client.drainInbox()),
	);

	let isShuttingDown = false;
	const shutdown = async (reason: string): Promise<void> => {
		if (isShuttingDown) return;
		isShuttingDown = true;
		logger.info({ reason }, "Shutting down WhatsApp test client MCP server");
		client.disconnect();
		await server.close().catch(() => {});
		process.exit(0);
	};

	process.once("SIGINT", () => void shutdown("SIGINT"));
	process.once("SIGTERM", () => void shutdown("SIGTERM"));
	process.stdin.once("end", () => void shutdown("stdin_end"));
	process.stdin.once("close", () => void shutdown("stdin_close"));

	if (client.hasCredentials()) {
		await client.connect();
	}

	await server.connect(new StdioServerTransport());
}

main().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	process.stderr.write(`FATAL: ${message}\n`);
	process.exit(1);
});
