import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import makeWASocket, { fetchLatestWaWebVersion } from "@whiskeysockets/baileys";
import { TestClientSocketManager } from "../../../src/test-client/socket/TestClientSocketManager";
import { TestClientConfigValues } from "../../../src/test-client/config/TestClientConfig";

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@whiskeysockets/baileys")>();
	const mockMakeWASocket = vi.fn().mockReturnValue({
		ev: { on: vi.fn() },
	});
	return {
		...actual,
		default: mockMakeWASocket,
		makeWASocket: mockMakeWASocket,
		fetchLatestWaWebVersion: vi.fn().mockResolvedValue({
			version: [2, 3000, 1057286283],
			isLatest: true,
		}),
		useMultiFileAuthState: vi.fn().mockResolvedValue({
			state: {},
			saveCreds: vi.fn(),
		}),
	};
});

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

	it("throws actionable error if getSocket is called when unauthenticated", () => {
		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		expect(() => manager.getSocket()).toThrow(
			'UNAUTHENTICATED: No WhatsApp credentials found. Please run "npm run test-client:login" to pair the test client.',
		);
	});

	it("detects credentials and populates phone number when creds.json is present", () => {
		fs.writeFileSync(
			path.join(tempAuthDir, "creds.json"),
			JSON.stringify({ me: { id: "918511449630:5@s.whatsapp.net" } }),
		);
		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		expect(manager.hasCredentials()).toBe(true);
		const status = manager.getStatus();
		expect(status.phoneNumber).toBe("918511449630");

		expect(() => manager.getSocket()).toThrow(
			"SOCKET_NOT_INITIALIZED: Connect must be called first",
		);

		fs.rmSync(tempAuthDir, { recursive: true, force: true });
	});

	it("fetches latest WhatsApp Web version and passes it to makeWASocket on connect", async () => {
		const manager = new TestClientSocketManager(
			{ ...mockConfig, authDir: path.join(os.tmpdir(), "unused-connect-auth") },
			mockLogger,
		);

		await manager.connect();

		expect(fetchLatestWaWebVersion).toHaveBeenCalledTimes(1);
		expect(makeWASocket).toHaveBeenCalledWith(
			expect.objectContaining({
				version: [2, 3000, 1057286283],
			}),
		);
	});
});
