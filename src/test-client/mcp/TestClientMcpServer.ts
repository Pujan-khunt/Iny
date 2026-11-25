import { McpServer } from "@modelcontextprotocol/sdk/server/mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio";
import { registerTestClientTools } from "./tools";
import { ToolExecutor } from "./ToolExecutor";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestClientConfigValues } from "../config/TestClientConfig";

/**
 * MCP Server exposing domain-locked WhatsApp test client tools over JSON-RPC stdio transport.
 */
export class TestClientMcpServer {
	private readonly server: McpServer;
	private readonly executor: ToolExecutor;

	/**
	 * Creates a new TestClientMcpServer instance.
	 *
	 * @param socketManager Socket manager providing Baileys connectivity and state.
	 * @param sender Outbound message sender targeting bot and group JIDs.
	 * @param awaiter Conversational reply awaiter capturing bot responses.
	 * @param buffer In-memory buffer storing recent incoming messages.
	 * @param config Validated test client configuration.
	 */
	constructor(
		socketManager: TestClientSocketManager,
		sender: TestMessageSender,
		awaiter: TestMessageAwaiter,
		buffer: RecentMessagesBuffer,
		config: TestClientConfigValues,
	) {
		this.server = new McpServer({ name: "iny-whatsapp-tester", version: "1.0.0" });
		this.executor = new ToolExecutor(socketManager, sender, awaiter, buffer, config);
		registerTestClientTools(this.server, this.executor);
	}

	/**
	 * Returns the list of registered MCP tool names.
	 *
	 * @returns Array of tool objects with name property.
	 */
	public listTools(): Array<{ name: string }> {
		const toolsRecord = (this.server as unknown as { _registeredTools: Record<string, unknown> })
			._registeredTools;
		return Object.keys(toolsRecord || {}).map((name) => ({ name }));
	}

	/**
	 * Dispatches tool execution by name with given input arguments.
	 *
	 * @param name Name of the MCP tool to execute.
	 * @param args Tool input arguments.
	 * @returns Resulting JSON-serializable output payload.
	 */
	public async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
		return this.executor.execute(name, args);
	}

	/**
	 * Connects the MCP server to stdio transport and starts processing incoming JSON-RPC requests.
	 */
	public async start(): Promise<void> {
		const transport = new StdioServerTransport();
		await this.server.connect(transport);
	}
}
