import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { TestClientSocketManager } from "../../../src/test-client/socket/TestClientSocketManager";
import { TestClientConfigValues } from "../../../src/test-client/config/TestClientConfig";

describe("TestClientSocketManager", () => {
	const tempAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "socket-test-auth-"));
	const mockConfig: TestClientConfigValues = {
		authDir: tempAuthDir,
		logFile: "/tmp/fake.log",
		botJid: "bot@s.whatsapp.net",
		testGroupJid: "group@g.us",
		logLevel: "silent",
	};
	const mockLogger: any = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

	it("reports unauthenticated if credentials directory is uninitialized", () => {
		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		expect(manager.hasCredentials()).toBe(false);
		const status = manager.getStatus();
		expect(status.isConnected).toBe(false);
		expect(status.targetBotJid).toBe("bot@s.whatsapp.net");
	});

	it("detects credentials when creds.json is present", () => {
		fs.writeFileSync(path.join(tempAuthDir, "creds.json"), "{}");
		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		expect(manager.hasCredentials()).toBe(true);
		fs.rmSync(tempAuthDir, { recursive: true, force: true });
	});

	it("throws if getSocket is called before connect", () => {
		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		expect(() => manager.getSocket()).toThrow(
			"SOCKET_NOT_INITIALIZED: Connect must be called first",
		);
	});
});
