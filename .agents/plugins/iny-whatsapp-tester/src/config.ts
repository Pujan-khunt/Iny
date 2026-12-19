/**
 * Environment configuration and SQLite auth-path resolution for the WhatsApp test-client plugin.
 */

import os from "node:os";
import path from "node:path";
import { WhatsAppJid } from "../../../../src/adapters/common/whatsapp/WhatsAppJid";

export const LOG_LEVELS = ["debug", "info", "warn", "error", "fatal", "silent"] as const;

export type TestClientLogLevel = (typeof LOG_LEVELS)[number];

export interface TestClientConfig {
	readonly authDbPath: string;
	readonly logFile: string;
	readonly botJid: string;
	readonly testGroupJid: string | null;
	readonly logLevel: TestClientLogLevel;
}

export function resolveAuthDbPath(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.TEST_WHATSAPP_AUTH_DB?.trim();
	if (configured) {
		return configured;
	}
	return path.join(os.homedir(), ".iny", "test_whatsapp_auth.sqlite");
}

function resolveLogLevel(raw: string | undefined): TestClientLogLevel {
	if (!raw) {
		return "info";
	}
	if ((LOG_LEVELS as readonly string[]).includes(raw)) {
		return raw as TestClientLogLevel;
	}
	throw new Error(`TEST_WHATSAPP_LOG_LEVEL must be one of: ${LOG_LEVELS.join(", ")}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): TestClientConfig {
	const rawBotJid = env.INY_BOT_JID?.trim();
	if (!rawBotJid) {
		throw new Error("INY_BOT_JID is required");
	}
	const botJid = WhatsAppJid.normalize(rawBotJid);
	if (botJid === null) {
		throw new Error("INY_BOT_JID must be a valid WhatsApp user JID or E.164 phone number");
	}

	const rawGroupJid = env.INY_TEST_GROUP_JID?.trim().toLowerCase();
	let testGroupJid: string | null = null;
	if (rawGroupJid) {
		if (!WhatsAppJid.isGroup(rawGroupJid)) {
			throw new Error("INY_TEST_GROUP_JID must be a valid WhatsApp group JID ending in @g.us");
		}
		testGroupJid = rawGroupJid;
	}

	const logFile =
		env.TEST_WHATSAPP_LOG_FILE?.trim() ||
		path.join(os.homedir(), ".iny", "logs", "test-client-mcp.log");

	return {
		authDbPath: resolveAuthDbPath(env),
		logFile,
		botJid,
		testGroupJid,
		logLevel: resolveLogLevel(env.TEST_WHATSAPP_LOG_LEVEL?.trim()),
	};
}
