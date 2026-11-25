import os from "os";
import path from "path";

/**
 * Immutable configuration values loaded for the test client subsystem.
 */
export interface TestClientConfigValues {
	authDir: string;
	logFile: string;
	botJid: string;
	testGroupJid: string;
	logLevel: string;
}

/**
 * Loads and validates environment variables for the WhatsApp test client.
 */
export class TestClientConfig {
	/**
	 * Reads configuration from process.env with zero-trust validation.
	 *
	 * @returns Validated test client configuration.
	 * @throws Error if INY_BOT_JID is missing or whitespace.
	 */
	public static load(): TestClientConfigValues {
		const botJid = process.env.INY_BOT_JID;
		if (!botJid || botJid.trim().length === 0) {
			throw new Error("MISSING_CONFIG: INY_BOT_JID must be configured");
		}

		const testGroupJid = process.env.INY_TEST_GROUP_JID || "";
		const homeDir = os.homedir();
		const authDir =
			process.env.TEST_WHATSAPP_AUTH_DIR || path.join(homeDir, ".iny", "test_whatsapp_auth");
		const logFile =
			process.env.TEST_WHATSAPP_LOG_FILE ||
			path.join(homeDir, ".iny", "logs", "test-client-mcp.log");
		const logLevel = process.env.TEST_WHATSAPP_LOG_LEVEL || "info";

		return { authDir, logFile, botJid, testGroupJid, logLevel };
	}
}
