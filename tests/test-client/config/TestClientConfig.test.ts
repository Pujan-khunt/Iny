import os from "node:os";
import path from "node:path";
import { describe, it, expect } from "vitest";
import {
	loadTestClientConfig,
	resolveTestClientAuthDir,
} from "../../../src/test-client/config/TestClientConfig";

const baseEnv = {
	INY_BOT_JID: "919999999999@s.whatsapp.net",
};

describe("TestClientConfig", () => {
	it("resolves default authDir without requiring INY_BOT_JID and honors trimmed overrides", () => {
		const defaultAuthDir = path.join(os.homedir(), ".iny", "test_whatsapp_auth");

		expect(resolveTestClientAuthDir({})).toBe(defaultAuthDir);
		expect(resolveTestClientAuthDir({ TEST_WHATSAPP_AUTH_DIR: "   " })).toBe(defaultAuthDir);
		expect(resolveTestClientAuthDir({ TEST_WHATSAPP_AUTH_DIR: "  /tmp/custom-auth  " })).toBe(
			"/tmp/custom-auth",
		);
	});

	it("resolves defaults when optional env vars are omitted or whitespace-only", () => {
		const config = loadTestClientConfig({
			...baseEnv,
			INY_TEST_GROUP_JID: "   ",
			TEST_WHATSAPP_AUTH_DIR: "",
			TEST_WHATSAPP_LOG_FILE: "   ",
			TEST_WHATSAPP_LOG_LEVEL: "   ",
		});

		expect(config.botJid).toBe("919999999999@s.whatsapp.net");
		expect(config.testGroupJid).toBeNull();
		expect(config.authDir).toBe(path.join(os.homedir(), ".iny", "test_whatsapp_auth"));
		expect(config.logFile).toBe(path.join(os.homedir(), ".iny", "logs", "test-client-mcp.log"));
		expect(config.logLevel).toBe("info");
	});

	it("honors explicit trimmed overrides and normalizes INY_TEST_GROUP_JID", () => {
		const config = loadTestClientConfig({
			...baseEnv,
			INY_TEST_GROUP_JID: "  120363000000000000@G.US  ",
			TEST_WHATSAPP_AUTH_DIR: "  /tmp/iny-auth  ",
			TEST_WHATSAPP_LOG_FILE: "  /tmp/iny-test.log  ",
			TEST_WHATSAPP_LOG_LEVEL: "debug",
		});

		expect(config.testGroupJid).toBe("120363000000000000@g.us");
		expect(config.authDir).toBe("/tmp/iny-auth");
		expect(config.logFile).toBe("/tmp/iny-test.log");
		expect(config.logLevel).toBe("debug");
	});

	const canonicalBotJidCases = [
		{
			label: "device suffix, whitespace, and uppercase domain",
			raw: "  919999999999:5@S.WHATSAPP.NET  ",
			expected: "919999999999@s.whatsapp.net",
		},
		{
			label: "legacy @c.us suffix",
			raw: "919999999999@c.us",
			expected: "919999999999@s.whatsapp.net",
		},
		{
			label: "raw E.164 phone number",
			raw: "+91 99999 99999",
			expected: "919999999999@s.whatsapp.net",
		},
		{
			label: "LID user JID",
			raw: "129322186711250:2@lid",
			expected: "129322186711250@lid",
		},
	];

	it.each(canonicalBotJidCases)("canonicalizes INY_BOT_JID from $label", ({ raw, expected }) => {
		const config = loadTestClientConfig({ INY_BOT_JID: raw });
		expect(config.botJid).toBe(expected);
	});

	const invalidEnvCases = [
		{
			label: "missing INY_BOT_JID",
			env: {},
			expectedError: "INY_BOT_JID is required",
		},
		{
			label: "whitespace-only INY_BOT_JID",
			env: { INY_BOT_JID: "   " },
			expectedError: "INY_BOT_JID is required",
		},
		{
			label: "group JID passed as INY_BOT_JID",
			env: { INY_BOT_JID: "120363000000000000@g.us" },
			expectedError: "INY_BOT_JID must be a valid WhatsApp user JID or E.164 phone number",
		},
		{
			label: "malformed non-JID INY_BOT_JID",
			env: { INY_BOT_JID: "not-a-jid" },
			expectedError: "INY_BOT_JID must be a valid WhatsApp user JID or E.164 phone number",
		},
		{
			label: "DM JID in INY_TEST_GROUP_JID",
			env: { ...baseEnv, INY_TEST_GROUP_JID: "919999999999@s.whatsapp.net" },
			expectedError: "INY_TEST_GROUP_JID must be a valid WhatsApp group JID ending in @g.us",
		},
		{
			label: "bare @g.us in INY_TEST_GROUP_JID",
			env: { ...baseEnv, INY_TEST_GROUP_JID: "@g.us" },
			expectedError: "INY_TEST_GROUP_JID must be a valid WhatsApp group JID ending in @g.us",
		},
		{
			label: "unsupported TEST_WHATSAPP_LOG_LEVEL",
			env: { ...baseEnv, TEST_WHATSAPP_LOG_LEVEL: "verbose" },
			expectedError: "TEST_WHATSAPP_LOG_LEVEL",
		},
	];

	it.each(invalidEnvCases)("rejects $label", ({ env, expectedError }) => {
		expect(() => loadTestClientConfig(env)).toThrow(expectedError);
	});
});
