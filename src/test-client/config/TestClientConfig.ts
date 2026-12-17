/**
 * Startup trust boundary for the WhatsApp test-client subsystem.
 * Validates environment variables via Zod and decouples `authDir` resolution
 * so `scripts/test-client-login.ts` can pair without requiring `INY_BOT_JID`.
 */

import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";

const LOG_LEVELS = ["debug", "info", "warn", "error", "fatal", "silent"] as const;

export type TestClientLogLevel = (typeof LOG_LEVELS)[number];

export interface TestClientConfig {
	readonly authDir: string;
	readonly logFile: string;
	readonly botJid: string;
	readonly testGroupJid: string | null;
	readonly logLevel: TestClientLogLevel;
}

/**
 * Replaces empty or whitespace-only strings with `undefined` so Zod defaults
 * and `.optional()` trigger instead of accepting or failing on blank values.
 */
function normalizeEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const normalized: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string" && value.trim() === "") {
			normalized[key] = undefined;
		} else {
			normalized[key] = value;
		}
	}
	return normalized;
}

/**
 * Resolves the Baileys credentials directory (`TEST_WHATSAPP_AUTH_DIR` or `~/.iny/test_whatsapp_auth`)
 * without requiring bot or group JIDs—used by both `loadTestClientConfig` and `scripts/test-client-login.ts`.
 */
export function resolveTestClientAuthDir(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.TEST_WHATSAPP_AUTH_DIR?.trim();
	if (configured) {
		return configured;
	}
	return path.join(os.homedir(), ".iny", "test_whatsapp_auth");
}

const testClientEnvSchema = z.object({
	INY_BOT_JID: z.string({ error: "INY_BOT_JID is required" }).transform((raw, ctx) => {
		const normalized = WhatsAppJid.normalize(raw);
		if (normalized === null) {
			ctx.addIssue({
				code: "custom",
				message: "INY_BOT_JID must be a valid WhatsApp user JID or E.164 phone number",
			});
			return z.NEVER;
		}
		return normalized;
	}),
	INY_TEST_GROUP_JID: z
		.string()
		.trim()
		.transform((raw) => raw.toLowerCase())
		.refine(
			(jid) => WhatsAppJid.isGroup(jid),
			"INY_TEST_GROUP_JID must be a valid WhatsApp group JID ending in @g.us",
		)
		.optional(),
	TEST_WHATSAPP_LOG_FILE: z.string().trim().min(1).optional(),
	TEST_WHATSAPP_LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
});

/**
 * Parses and validates all test-client environment variables into an immutable `TestClientConfig`.
 */
export function loadTestClientConfig(env: NodeJS.ProcessEnv = process.env): TestClientConfig {
	const result = testClientEnvSchema.safeParse(normalizeEnv(env));
	if (!result.success) {
		throw new Error(`Invalid test client environment variables:\n${z.prettifyError(result.error)}`);
	}

	return {
		authDir: resolveTestClientAuthDir(env),
		logFile:
			result.data.TEST_WHATSAPP_LOG_FILE ??
			path.join(os.homedir(), ".iny", "logs", "test-client-mcp.log"),
		botJid: result.data.INY_BOT_JID,
		testGroupJid: result.data.INY_TEST_GROUP_JID ?? null,
		logLevel: result.data.TEST_WHATSAPP_LOG_LEVEL,
	};
}
