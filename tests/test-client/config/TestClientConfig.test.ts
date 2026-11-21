import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { TestClientConfig } from "../../../src/test-client/config/TestClientConfig";

describe("TestClientConfig", () => {
	const originalEnv = process.env;

	beforeEach(() => {
		process.env = { ...originalEnv };
	});

	afterEach(() => {
		process.env = originalEnv;
	});

	it("resolves default auth and log paths when optional env vars are omitted", () => {
		process.env.INY_BOT_JID = "919999999999@s.whatsapp.net";
		process.env.INY_TEST_GROUP_JID = "120363000000000000@g.us";

		const config = TestClientConfig.load();
		expect(config.botJid).toBe("919999999999@s.whatsapp.net");
		expect(config.testGroupJid).toBe("120363000000000000@g.us");
		expect(config.authDir).toContain(".iny/test_whatsapp_auth");
		expect(config.logFile).toContain(".iny/logs/test-client-mcp.log");
	});

	it("throws an error when INY_BOT_JID is missing", () => {
		delete process.env.INY_BOT_JID;
		process.env.INY_TEST_GROUP_JID = "120363000000000000@g.us";

		expect(() => TestClientConfig.load()).toThrow("MISSING_CONFIG: INY_BOT_JID must be configured");
	});
});
