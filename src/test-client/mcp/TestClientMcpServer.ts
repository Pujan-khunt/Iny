/**
 * Wraps the `@modelcontextprotocol/sdk` `McpServer` and exposes start/stop lifecycle hooks
 * over stdio (or an injected `Transport` in tests).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport";
import type { TestClientConfig } from "../config/TestClientConfig";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { ToolExecutor } from "./ToolExecutor";
import { registerTestClientTools } from "./tools";

/** MCP server exposing domain-locked WhatsApp test client tools. */
export class TestClientMcpServer {
	private readonly server: McpServer;

	constructor(
		socketManager: TestClientSocketManager,
		sender: TestMessageSender,
		awaiter: TestMessageAwaiter,
		buffer: RecentMessagesBuffer,
		config: TestClientConfig,
	) {
		this.server = new McpServer({ name: "iny-whatsapp-tester", version: "1.0.0" });
		const executor = new ToolExecutor(socketManager, sender, awaiter, buffer, config);
		registerTestClientTools(this.server, executor);
	}

	/** Connects the MCP server to `transport` (defaults to JSON-RPC stdio). */
	public async start(transport: Transport = new StdioServerTransport()): Promise<void> {
		await this.server.connect(transport);
	}

	/** Closes the active MCP server transport cleanly. */
	public async stop(): Promise<void> {
		await this.server.close();
	}
}
