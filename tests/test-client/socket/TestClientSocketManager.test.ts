import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import makeWASocket, {
	DisconnectReason,
	fetchLatestWaWebVersion,
	type proto,
	useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import type { Logger } from "pino";
import type { TestClientConfig } from "../../../src/test-client/config/TestClientConfig";
import { TestClientSocketManager } from "../../../src/test-client/socket/TestClientSocketManager";

interface FakeSocket {
	ev: EventEmitter;
	end: ReturnType<typeof vi.fn>;
	user?: { id: string };
}

function createFakeSocket(userId?: string): FakeSocket {
	return {
		ev: new EventEmitter(),
		end: vi.fn(),
		user: userId ? { id: userId } : undefined,
	};
}

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@whiskeysockets/baileys")>();
	const mockMakeWASocket = vi.fn();
	return {
		...actual,
		default: mockMakeWASocket,
		makeWASocket: mockMakeWASocket,
		fetchLatestWaWebVersion: vi.fn(),
		useMultiFileAuthState: vi.fn(),
	};
});

function createMockLogger(): Logger {
	const stub: Pick<Logger, "info" | "warn" | "error" | "debug"> = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	};
	return stub as Logger;
}

describe("TestClientSocketManager", () => {
	let tempAuthDir: string;
	let mockConfig: TestClientConfig;
	let mockLogger: Logger;
	let saveCredsMock: ReturnType<typeof vi.fn<() => Promise<void>>>;

	beforeEach(() => {
		tempAuthDir = fs.mkdtempSync(path.join(os.tmpdir(), "socket-test-auth-"));
		mockConfig = {
			authDir: tempAuthDir,
			logFile: "/tmp/fake.log",
			botJid: "bot@s.whatsapp.net",
			testGroupJid: "group@g.us",
			logLevel: "silent",
		};
		mockLogger = createMockLogger();
		saveCredsMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

		vi.mocked(fetchLatestWaWebVersion).mockResolvedValue({
			version: [2, 3000, 1057286283],
			isLatest: true,
		});
		vi.mocked(useMultiFileAuthState).mockResolvedValue({
			state: {} as Awaited<ReturnType<typeof useMultiFileAuthState>>["state"],
			saveCreds: saveCredsMock,
		});
		vi.mocked(makeWASocket).mockImplementation(
			() => createFakeSocket() as unknown as ReturnType<typeof makeWASocket>,
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.clearAllMocks();
		fs.rmSync(tempAuthDir, { recursive: true, force: true });
	});

	it("reports unauthenticated status and throws UNAUTHENTICATED before creds exist", () => {
		const manager = new TestClientSocketManager(mockConfig, mockLogger);

		expect(manager.hasCredentials()).toBe(false);
		expect(manager.getStatus()).toMatchObject({
			isConnected: false,
			phoneNumber: undefined,
			targetBotJid: "bot@s.whatsapp.net",
			targetGroupJid: "group@g.us",
			authDir: tempAuthDir,
			logFile: "/tmp/fake.log",
		});
		expect(() => manager.getSocket()).toThrow(
			'UNAUTHENTICATED: No WhatsApp credentials found. Please run "npm run test-client:login" to pair the test client.',
		);
	});

	it("extracts phone number from creds.json and handles corrupt or LID-only entries safely", () => {
		fs.writeFileSync(
			path.join(tempAuthDir, "creds.json"),
			JSON.stringify({ me: { id: "918511449630:5@s.whatsapp.net" } }),
		);
		const manager = new TestClientSocketManager(mockConfig, mockLogger);

		expect(manager.hasCredentials()).toBe(true);
		expect(manager.getStatus().phoneNumber).toBe("918511449630");
		expect(() => manager.getSocket()).toThrow(
			"SOCKET_NOT_INITIALIZED: Connect must be called first",
		);

		fs.writeFileSync(
			path.join(tempAuthDir, "creds.json"),
			JSON.stringify({ me: { id: "129322186711250@lid" } }),
		);
		expect(manager.getStatus().phoneNumber).toBeUndefined();

		fs.writeFileSync(path.join(tempAuthDir, "creds.json"), "{corrupt-json");
		expect(manager.getStatus().phoneNumber).toBeUndefined();
	});

	it("prefers live socket PNJID over creds.json and falls back to creds.json when live user is a LID", async () => {
		fs.writeFileSync(
			path.join(tempAuthDir, "creds.json"),
			JSON.stringify({ me: { id: "911111111111@s.whatsapp.net" } }),
		);
		const liveSocket = createFakeSocket("919999999999:2@s.whatsapp.net");
		const lidSocket = createFakeSocket("129322186711250@lid");
		vi.mocked(makeWASocket)
			.mockReturnValueOnce(liveSocket as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(lidSocket as unknown as ReturnType<typeof makeWASocket>);

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();

		expect(manager.getStatus().phoneNumber).toBe("919999999999");
		expect(manager.getSocket()).toBe(liveSocket);

		await manager.connect();
		expect(manager.getStatus().phoneNumber).toBe("911111111111");
	});

	it("negotiates WA Web version, warns on fallback, and skips reconnect if already open", async () => {
		const sock = createFakeSocket();
		vi.mocked(makeWASocket).mockReturnValueOnce(sock as unknown as ReturnType<typeof makeWASocket>);
		vi.mocked(fetchLatestWaWebVersion).mockResolvedValueOnce({
			version: [2, 3000, 999],
			isLatest: false,
			error: new Error("offline"),
		});

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();

		expect(mockLogger.warn).toHaveBeenCalledWith(
			{ err: "offline" },
			"Could not fetch latest WhatsApp Web version; using bundled default",
		);
		expect(makeWASocket).toHaveBeenCalledWith(
			expect.objectContaining({
				version: [2, 3000, 999],
			}),
		);

		sock.ev.emit("connection.update", { connection: "open" });
		expect(manager.getStatus().isConnected).toBe(true);

		await manager.connect();
		expect(makeWASocket).toHaveBeenCalledTimes(1);
	});

	it("applies capped exponential backoff on close, resets on open, and ignores stale sockets", async () => {
		vi.useFakeTimers();
		const sock1 = createFakeSocket();
		const sock2 = createFakeSocket();
		const sock3 = createFakeSocket();
		vi.mocked(makeWASocket)
			.mockReturnValueOnce(sock1 as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(sock2 as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(sock3 as unknown as ReturnType<typeof makeWASocket>);

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();
		sock1.ev.emit("connection.update", { connection: "open" });

		// First close schedules 1_000ms reconnect
		sock1.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: new Error("network drop") },
		});
		expect(manager.getStatus().isConnected).toBe(false);

		await vi.advanceTimersByTimeAsync(999);
		expect(makeWASocket).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(makeWASocket).toHaveBeenCalledTimes(2);
		expect(sock1.end).toHaveBeenCalledWith(undefined);

		// Delayed close on replaced sock1 is ignored
		sock2.ev.emit("connection.update", { connection: "open" });
		sock1.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: new Error("stale") },
		});
		expect(manager.getStatus().isConnected).toBe(true);

		// Closing sock2 starts backoff again at 1_000ms because open reset reconnectAttempts
		sock2.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: new Error("drop 2") },
		});
		await vi.advanceTimersByTimeAsync(1_000);
		expect(makeWASocket).toHaveBeenCalledTimes(3);

		// Closing sock3 without open uses 2_000ms backoff
		sock3.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: new Error("drop 3") },
		});
		await vi.advanceTimersByTimeAsync(1_999);
		expect(makeWASocket).toHaveBeenCalledTimes(3);
		await vi.advanceTimersByTimeAsync(1);
		expect(makeWASocket).toHaveBeenCalledTimes(4);
	});

	it("reconnects immediately on restartRequired (515) and halts on loggedOut (401) and badSession (500)", async () => {
		vi.useFakeTimers();
		const sock1 = createFakeSocket();
		const sock2 = createFakeSocket();
		const sock3 = createFakeSocket();
		vi.mocked(makeWASocket)
			.mockReturnValueOnce(sock1 as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(sock2 as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(sock3 as unknown as ReturnType<typeof makeWASocket>);

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();

		sock1.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: { output: { statusCode: DisconnectReason.restartRequired } } },
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(makeWASocket).toHaveBeenCalledTimes(2);

		sock2.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut } } },
		});
		await vi.advanceTimersByTimeAsync(20_000);
		expect(makeWASocket).toHaveBeenCalledTimes(2);
		expect(mockLogger.warn).toHaveBeenCalledWith(
			{ statusCode: DisconnectReason.loggedOut },
			"Test WhatsApp logged out, manual re-login required",
		);

		await manager.connect();
		expect(makeWASocket).toHaveBeenCalledTimes(3);

		sock3.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: { output: { statusCode: DisconnectReason.badSession } } },
		});
		await vi.advanceTimersByTimeAsync(20_000);
		expect(makeWASocket).toHaveBeenCalledTimes(3);
		expect(mockLogger.error).toHaveBeenCalledWith(
			{ statusCode: DisconnectReason.badSession },
			"Test WhatsApp session corrupted (badSession), manual re-login required",
		);
	});

	it("persists creds.update and logs failures without crashing", async () => {
		const sock = createFakeSocket();
		vi.mocked(makeWASocket).mockReturnValueOnce(sock as unknown as ReturnType<typeof makeWASocket>);
		saveCredsMock.mockRejectedValueOnce(new Error("disk full"));

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();

		sock.ev.emit("creds.update", {});
		await Promise.resolve();
		expect(saveCredsMock).toHaveBeenCalledTimes(1);
		expect(mockLogger.error).toHaveBeenCalledWith(
			{ err: "disk full" },
			"Failed to save WhatsApp test client credentials",
		);
	});

	it("fans out messages.upsert, supports unsubscribe, and isolates handler exceptions", async () => {
		const sock = createFakeSocket();
		vi.mocked(makeWASocket).mockReturnValueOnce(sock as unknown as ReturnType<typeof makeWASocket>);

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		const first = vi.fn(() => {
			throw new Error("boom");
		});
		const second = vi.fn();
		const unsubscribeFirst = manager.onMessage(first);
		manager.onMessage(second);

		await manager.connect();

		const message = { key: { id: "m1" } } as proto.IWebMessageInfo;
		sock.ev.emit("messages.upsert", { messages: [message] });

		expect(first).toHaveBeenCalledWith(message);
		expect(second).toHaveBeenCalledWith(message);
		expect(mockLogger.error).toHaveBeenCalledWith(
			{ err: "boom" },
			"Message handler failed in TestClientSocketManager",
		);

		unsubscribeFirst();
		sock.ev.emit("messages.upsert", { messages: [message] });
		expect(first).toHaveBeenCalledTimes(1);
		expect(second).toHaveBeenCalledTimes(2);
	});

	it("disconnect() clears pending timers, closes socket, and aborts in-flight connect", async () => {
		vi.useFakeTimers();
		const sock = createFakeSocket();
		vi.mocked(makeWASocket).mockReturnValueOnce(sock as unknown as ReturnType<typeof makeWASocket>);

		const manager = new TestClientSocketManager(mockConfig, mockLogger);
		await manager.connect();
		sock.ev.emit("connection.update", { connection: "open" });

		sock.ev.emit("connection.update", {
			connection: "close",
			lastDisconnect: { error: new Error("temporary") },
		});
		manager.disconnect();

		expect(sock.end).toHaveBeenCalledWith(undefined);
		expect(manager.getStatus().isConnected).toBe(false);
		await vi.advanceTimersByTimeAsync(20_000);
		expect(makeWASocket).toHaveBeenCalledTimes(1);

		// In-flight connect aborted by disconnect() must not instantiate a socket
		let resolveVersion!: (value: { version: [number, number, number]; isLatest: true }) => void;
		vi.mocked(fetchLatestWaWebVersion).mockReturnValueOnce(
			new Promise((resolve) => {
				resolveVersion = resolve;
			}),
		);
		const pendingConnect = manager.connect();
		await Promise.resolve();
		manager.disconnect();
		resolveVersion({ version: [2, 3000, 1], isLatest: true });
		await pendingConnect;
		expect(makeWASocket).toHaveBeenCalledTimes(1);
	});

	it("halts reconnects, releases session lock, and surfaces lastError on 440, 403, and 411", async () => {
		vi.useFakeTimers();
		const lockPath = path.join(tempAuthDir, ".session.lock");
		const terminalCases: ReadonlyArray<{
			readonly code: number;
			readonly expectedPrefix: string;
		}> = [
			{ code: DisconnectReason.connectionReplaced, expectedPrefix: "CONNECTION_REPLACED:" },
			{ code: DisconnectReason.forbidden, expectedPrefix: "FORBIDDEN:" },
			{ code: DisconnectReason.multideviceMismatch, expectedPrefix: "MULTIDEVICE_MISMATCH:" },
		];

		for (const testCase of terminalCases) {
			const sock = createFakeSocket();
			vi.mocked(makeWASocket).mockReturnValueOnce(
				sock as unknown as ReturnType<typeof makeWASocket>,
			);
			const manager = new TestClientSocketManager(mockConfig, mockLogger);
			await manager.connect();
			expect(fs.existsSync(lockPath)).toBe(true);

			const callsBeforeClose = vi.mocked(makeWASocket).mock.calls.length;
			sock.ev.emit("connection.update", {
				connection: "close",
				lastDisconnect: { error: { output: { statusCode: testCase.code } } },
			});

			await vi.advanceTimersByTimeAsync(20_000);
			expect(makeWASocket).toHaveBeenCalledTimes(callsBeforeClose);
			expect(fs.existsSync(lockPath)).toBe(false);
			expect(manager.getStatus().lastError).toContain(testCase.expectedPrefix);
			expect(() => manager.getSocket()).toThrow(testCase.expectedPrefix);
		}
	});

	it("refuses concurrent connect() on locked authDir until owner disconnects", async () => {
		const sock1 = createFakeSocket("911111111111@s.whatsapp.net");
		const sock2 = createFakeSocket("911111111111@s.whatsapp.net");
		vi.mocked(makeWASocket)
			.mockReturnValueOnce(sock1 as unknown as ReturnType<typeof makeWASocket>)
			.mockReturnValueOnce(sock2 as unknown as ReturnType<typeof makeWASocket>);

		const primary = new TestClientSocketManager(mockConfig, mockLogger);
		const secondary = new TestClientSocketManager(mockConfig, mockLogger);

		await primary.connect();
		await secondary.connect();

		expect(makeWASocket).toHaveBeenCalledTimes(1);
		expect(secondary.getStatus().isConnected).toBe(false);
		expect(secondary.getStatus().lastError).toContain("SESSION_LOCKED:");
		expect(() => secondary.getSocket()).toThrow(/SESSION_LOCKED:/);

		primary.disconnect();
		await secondary.connect();

		expect(makeWASocket).toHaveBeenCalledTimes(2);
		expect(secondary.getStatus().lastError).toBeUndefined();
		secondary.disconnect();
	});
});
