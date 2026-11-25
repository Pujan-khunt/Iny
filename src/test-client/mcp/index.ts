import { suppressLibsignalLogs } from "../../adapters/outbound/whatsapp/suppressLibsignalLogs";
import { TestClientConfig } from "../config/TestClientConfig";
import { createTestClientLogger } from "../logging/TestClientLogger";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";
import { RecentMessagesBuffer } from "../messaging/RecentMessagesBuffer";
import { TestMessageAwaiter } from "../messaging/TestMessageAwaiter";
import { TestMessageSender } from "../messaging/TestMessageSender";
import { TestClientMcpServer } from "./TestClientMcpServer";

// Suppress libsignal session ratchet dumps and ensure console logs never pollute stdio JSON-RPC
suppressLibsignalLogs();
console.log = (...args) => console.error(...args);
console.info = (...args) => console.error(...args);

async function main(): Promise<void> {
	const config = TestClientConfig.load();
	const logger = createTestClientLogger(config.logFile, config.logLevel);

	const socketMgr = new TestClientSocketManager(config, logger);
	const buffer = new RecentMessagesBuffer();
	const awaiter = new TestMessageAwaiter(config.botJid, buffer, config.testGroupJid);
	const sender = new TestMessageSender(socketMgr, config.botJid, config.testGroupJid);

	socketMgr.onMessage((msg) => awaiter.handleIncomingMessage(msg));

	if (socketMgr.hasCredentials()) {
		await socketMgr.connect();
	}

	const server = new TestClientMcpServer(socketMgr, sender, awaiter, buffer, config);
	await server.start();
}

main().catch((err: unknown) => {
	const message = err instanceof Error ? err.message : String(err);
	process.stderr.write(`FATAL: ${message}\n`);
	process.exit(1);
});
