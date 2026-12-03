import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config";

const baseEnv = {
	DEEPSEEK_API_KEY: "test-key",
	BOT_PHONE_NUMBER: "15551234567",
	DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/iny",
	FOOD_ANNOUNCEMENTS_GROUP_JID: "120363025343425345@g.us",
};

describe("Config", () => {
	it("normalizes blank optional values to undefined while still rejecting blank required values", () => {
		const config = loadConfig({
			...baseEnv,
			LOG_LEVEL: "   ",
			DB_MAX_CONNECTIONS: "",
			LOG_TO_FILE: "   ",
		});

		expect(config.LOG_LEVEL).toBe("info");
		expect(config.DB_MAX_CONNECTIONS).toBe(10);
		expect(config.LOG_TO_FILE).toBe(true);

		expect(() => loadConfig({ ...baseEnv, DEEPSEEK_API_KEY: "   " })).toThrow("DEEPSEEK_API_KEY");
	});

	const invalidBotPhoneCases = [
		{ label: "formatting characters", value: "+91 (987) 654-3210" },
		{ label: "fewer than 7 digits", value: "123456" },
		{ label: "more than 15 digits", value: "1234567890123456" },
	];

	it.each(invalidBotPhoneCases)("rejects BOT_PHONE_NUMBER with $label", ({ value }) => {
		expect(() => loadConfig({ ...baseEnv, BOT_PHONE_NUMBER: value })).toThrow(
			"BOT_PHONE_NUMBER must contain 7 to 15 digits",
		);
	});

	const validPostgresUriCases = [
		{ scheme: "postgres://", uri: "postgres://postgres:postgres@localhost:5432/iny" },
		{ scheme: "postgresql://", uri: "postgresql://postgres:postgres@localhost:5432/iny" },
	];

	it.each(validPostgresUriCases)("accepts the $scheme URI scheme", ({ uri }) => {
		const config = loadConfig({ ...baseEnv, DATABASE_URL: uri });

		expect(config.DATABASE_URL).toBe(uri);
	});

	const invalidRefineCases = [
		{
			label: "non-Postgres DATABASE_URL",
			envOverrides: { DATABASE_URL: "mysql://root:pass@localhost:3306/db" },
			expectedError: "PostgreSQL connection URI",
		},
		{
			label: "DM JID in FOOD_ANNOUNCEMENTS_GROUP_JID",
			envOverrides: { FOOD_ANNOUNCEMENTS_GROUP_JID: "user@s.whatsapp.net" },
			expectedError: "ending in @g.us",
		},
		{
			label: "bare @g.us in FOOD_ANNOUNCEMENTS_GROUP_JID",
			envOverrides: { FOOD_ANNOUNCEMENTS_GROUP_JID: "@g.us" },
			expectedError: "ending in @g.us",
		},
	];

	it.each(invalidRefineCases)("rejects $label", ({ envOverrides, expectedError }) => {
		expect(() => loadConfig({ ...baseEnv, ...envOverrides })).toThrow(expectedError);
	});

	it("resolves NODE_ENV logging defaults while preserving explicit false in development", () => {
		const devConfig = loadConfig({ ...baseEnv, NODE_ENV: "development" });
		const testConfig = loadConfig({ ...baseEnv, NODE_ENV: "test" });
		const prodConfig = loadConfig({ ...baseEnv, NODE_ENV: "production" });
		const explicitFalseDev = loadConfig({
			...baseEnv,
			NODE_ENV: "development",
			LOG_TO_FILE: "false",
			LOG_PRETTY_CONSOLE: "no",
		});

		expect(devConfig.LOG_TO_FILE).toBe(true);
		expect(devConfig.LOG_PRETTY_CONSOLE).toBe(true);
		expect(testConfig.LOG_TO_FILE).toBe(false);
		expect(testConfig.LOG_PRETTY_CONSOLE).toBe(false);
		expect(prodConfig.LOG_TO_FILE).toBe(false);
		expect(prodConfig.LOG_PRETTY_CONSOLE).toBe(false);
		expect(explicitFalseDev.LOG_TO_FILE).toBe(false);
		expect(explicitFalseDev.LOG_PRETTY_CONSOLE).toBe(false);
	});

	it("throws formatted Zod validation details in the Error message", () => {
		// The `s` (dotAll) flag allows `.` to match across newlines in the multi-line Zod error.
		expect(() => loadConfig({})).toThrow(/Invalid environment variables:.*DEEPSEEK_API_KEY/s);
	});
});
