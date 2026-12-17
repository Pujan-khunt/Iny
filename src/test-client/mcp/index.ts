/**
 * Composition root for the WhatsApp test-client MCP stdio server.
 * Guards stdout for JSON-RPC framing, wires runtime components, and handles graceful shutdown.
 */

import { suppressLibsignalLogs } from "../../adapters/outbound/whatsapp/suppressLibsignalLogs";
import { loadTestClientConfig } from "../config/TestClientConfig";
import { createTestClientLogger } from "../logging/TestClientLogger";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { TestClientMcpServer } from "./TestClientMcpServer";

// Redirect console.log/info to stderr BEFORE suppressLibsignalLogs() so the
// libsignal console.info ratchet filter wraps the stderr redirect instead of being overwritten.
console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);
suppressLibsignalLogs();

async function main(): Promise<void> {
	const config = loadTestClientConfig();
	const logger = createTestClientLogger(config.logFile, config.logLevel);

	const socketMgr = new TestClientSocketManager(config, logger);
	const buffer = new RecentMessagesBuffer();
	const awaiter = new TestMessageAwaiter(config.botJid, buffer, config.testGroupJid);
	const sender = new TestMessageSender(socketMgr, config.botJid, config.testGroupJid);

	socketMgr.onMessage((msg) => awaiter.handleIncomingMessage(msg));

	const server = new TestClientMcpServer(socketMgr, sender, awaiter, buffer, config);

	let isShuttingDown = false;
	const shutdown = async (reason: string): Promise<void> => {
		if (isShuttingDown) {
			return;
		}
		isShuttingDown = true;
		logger.info({ reason }, "Shutting down WhatsApp test client MCP server");
		awaiter.dispose();
		socketMgr.disconnect();
		await server.stop().catch(() => {});
		process.exit(0);
	};

	process.once("SIGINT", () => void shutdown("SIGINT"));
	process.once("SIGTERM", () => void shutdown("SIGTERM"));
	process.stdin.once("end", () => void shutdown("stdin_end"));
	process.stdin.once("close", () => void shutdown("stdin_close"));

	if (socketMgr.hasCredentials()) {
		await socketMgr.connect();
	}

	await server.start();
}

main().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	process.stderr.write(`FATAL: ${message}\n`);
	process.exit(1);
});
