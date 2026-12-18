import { describe, it, expect, vi, beforeEach } from "vitest";
import { Boom } from "@hapi/boom";
import makeWASocket, { DisconnectReason, fetchLatestWaWebVersion } from "@whiskeysockets/baileys";
import {
	BaileysConnectionManager,
	type BaileysConnectionManagerOptions,
	type StartConnectionOptions,
} from "../../../../src/adapters/outbound/whatsapp/BaileysConnectionManager";
import { BaileysPairingManager } from "../../../../src/adapters/outbound/whatsapp/BaileysPairingManager";
import type { BaileysSessionManagerPort } from "../../../../src/adapters/outbound/whatsapp/PostgresBaileysSessionManager";
import type { LoggerPort } from "../../../../src/core/ports/LoggerPort";

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@whiskeysockets/baileys")>();
	const mockMakeWASocket = vi.fn();
	return {
		...actual,
		default: mockMakeWASocket,
		makeWASocket: mockMakeWASocket,
		fetchLatestWaWebVersion: vi.fn().mockResolvedValue({
			version: [2, 3000, 1],
			isLatest: true,
		}),
	};
});

type ProcessHandler = (events: Record<string, unknown>) => Promise<void>;

function createMockSocket(registered = false) {
	let processHandler: ProcessHandler | null = null;
	const socket = {
		sendMessage: vi.fn().mockResolvedValue({}),
		end: vi.fn(),
		authState: { creds: { registered } },
		ev: {
			process: vi.fn().mockImplementation((handler: ProcessHandler) => {
				processHandler = handler;
			}),
		},
		getProcessHandler: (): ProcessHandler => {
			if (!processHandler) {
				throw new Error("sock.ev.process was not registered");
			}
			return processHandler;
		},
	};
	return socket;
}

function makeOptions(overrides: Partial<StartConnectionOptions> = {}): StartConnectionOptions {
	return {
		session: {
			state: { creds: { registered: true } as never, keys: {} as never },
			saveCreds: vi.fn().mockResolvedValue(undefined),
		},
		botPhoneNumber: "919876543210",
		...overrides,
	};
}

describe("BaileysConnectionManager", () => {
	let mockLogger: LoggerPort;
	let mockPairingManager: BaileysPairingManager;
	let mockSessionManager: BaileysSessionManagerPort;

	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(fetchLatestWaWebVersion).mockResolvedValue({
			version: [2, 3000, 1],
			isLatest: true,
		});
		mockLogger = {
			debug: vi.fn(),
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			fatal: vi.fn(),
			child: vi.fn().mockReturnThis(),
		};
		mockPairingManager = new BaileysPairingManager(mockLogger);
		mockSessionManager = {
			initSession: vi.fn(),
			purgeSession: vi.fn().mockResolvedValue(undefined),
		};
	});

	function createManager(options?: BaileysConnectionManagerOptions): BaileysConnectionManager {
		return new BaileysConnectionManager(
			mockLogger,
			mockPairingManager,
			mockSessionManager,
			options,
		);
	}

	describe("connection status & disconnect", () => {
		it("should report disconnected initially", () => {
			const manager = createManager();
			expect(manager.isConnected()).toBe(false);
			expect(manager.getSocket()).toBeNull();
		});

		it("should end socket and clear reference on disconnect()", async () => {
			const mockSocket = createMockSocket();
			vi.mocked(makeWASocket).mockReturnValue(mockSocket as never);
			const manager = createManager();

			await manager.start(makeOptions());
			expect(manager.isConnected()).toBe(true);
			expect(manager.getSocket()).toBe(mockSocket);

			manager.disconnect();

			expect(mockSocket.end).toHaveBeenCalledWith(undefined);
			expect(manager.isConnected()).toBe(false);
			expect(manager.getSocket()).toBeNull();
		});
	});

	describe("handleConnectionClose", () => {
		it("should recommend immediate 0ms reconnect on DisconnectReason.restartRequired (515)", () => {
			const manager = createManager();
			const boomError = new Boom("Restart required", {
				statusCode: DisconnectReason.restartRequired,
			});

			const result = manager.handleConnectionClose(boomError);
			expect(result).toEqual({ shouldReconnect: true, purgeSession: false, delayMs: 0 });
			expect(mockLogger.info).toHaveBeenCalledWith(
				"WhatsApp restart required by server. Reconnecting immediately.",
			);
		});

		it("should recommend scheduled reconnect with exponential backoff on transient connectionLost (408)", () => {
			const manager = createManager({ reconnectDelayMs: 5_000, maxReconnectDelayMs: 12_000 });
			const boomError = new Boom("Connection lost", {
				statusCode: DisconnectReason.connectionLost,
			});

			const result1 = manager.handleConnectionClose(boomError);
			expect(result1).toEqual({ shouldReconnect: true, purgeSession: false, delayMs: 5_000 });
			expect(mockLogger.warn).toHaveBeenCalledWith(
				"WhatsApp connection closed. Attempting reconnect.",
				{
					error: boomError,
					statusCode: DisconnectReason.connectionLost,
					attempt: 1,
					delayMs: 5_000,
				},
			);

			const result2 = manager.handleConnectionClose(boomError);
			expect(result2).toEqual({ shouldReconnect: true, purgeSession: false, delayMs: 10_000 });

			const result3 = manager.handleConnectionClose(boomError);
			expect(result3).toEqual({ shouldReconnect: true, purgeSession: false, delayMs: 12_000 });
		});

		const terminalCases = [
			{
				code: DisconnectReason.loggedOut,
				purgeSession: true,
				fatalReason: "whatsapp-logged-out",
				logMessage: "WhatsApp session was logged out by the device. Credential purge required.",
			},
			{
				code: DisconnectReason.connectionReplaced,
				purgeSession: false,
				fatalReason: "whatsapp-connection-replaced",
				logMessage: "WhatsApp connection replaced by another session. Stopping reconnects.",
			},
			{
				code: DisconnectReason.forbidden,
				purgeSession: false,
				fatalReason: "whatsapp-forbidden",
				logMessage: "WhatsApp connection forbidden. Stopping reconnects.",
			},
			{
				code: DisconnectReason.multideviceMismatch,
				purgeSession: false,
				fatalReason: "whatsapp-multidevice-mismatch",
				logMessage: "WhatsApp multi-device mismatch. Stopping reconnects.",
			},
		];

		it.each(terminalCases)(
			"should abort reconnect on terminal statusCode $code ($fatalReason)",
			({ code, purgeSession, fatalReason, logMessage }) => {
				const manager = createManager();
				const boomError = new Boom("Terminal disconnect", { statusCode: code });

				const result = manager.handleConnectionClose(boomError);
				expect(result).toEqual({
					shouldReconnect: false,
					purgeSession,
					fatalReason,
				});
				expect(mockLogger.fatal).toHaveBeenCalledWith(logMessage, {
					error: boomError,
					statusCode: code,
				});
			},
		);

		it("should retry badSession (500) with bounded backoff and exhaust after maxBadSessionRetries without purging", () => {
			const manager = createManager({
				maxBadSessionRetries: 2,
				reconnectDelayMs: 3_000,
				maxReconnectDelayMs: 60_000,
			});
			const boomError = new Boom("Stream Errored (ack)", {
				statusCode: DisconnectReason.badSession,
				data: { tag: "ack" },
			});

			expect(manager.handleConnectionClose(boomError)).toEqual({
				shouldReconnect: true,
				purgeSession: false,
				delayMs: 3_000,
			});
			expect(manager.handleConnectionClose(boomError)).toEqual({
				shouldReconnect: true,
				purgeSession: false,
				delayMs: 6_000,
			});
			expect(manager.handleConnectionClose(boomError)).toEqual({
				shouldReconnect: false,
				purgeSession: false,
				fatalReason: "whatsapp-bad-session",
			});
			expect(mockLogger.fatal).toHaveBeenCalledWith(
				"WhatsApp session failed repeatedly with badSession (500). Exhausted retries.",
				{
					error: boomError,
					statusCode: DisconnectReason.badSession,
					disconnectData: { tag: "ack" },
					attempts: 3,
				},
			);
		});

		it.each([new Error("Socket pipe broken"), undefined])(
			"should warn and recommend reconnect for non-Boom or undefined error: %s",
			(err) => {
				const manager = createManager();
				const result = manager.handleConnectionClose(err);
				expect(result).toEqual({
					shouldReconnect: true,
					purgeSession: false,
					delayMs: 3_000,
				});
				expect(mockLogger.warn).toHaveBeenCalledWith(
					"WhatsApp connection closed. Attempting reconnect.",
					{ error: err, attempt: 1, delayMs: 3_000 },
				);
			},
		);
	});

	describe("start & socket lifecycle", () => {
		let mockSocket: ReturnType<typeof createMockSocket>;

		beforeEach(() => {
			mockSocket = createMockSocket();
			vi.mocked(makeWASocket).mockReturnValue(mockSocket as never);
		});

		it("should initialize socket, pass WA Web version, and warn when version fetch falls back", async () => {
			const versionError = { message: "fetch failed" };
			vi.mocked(fetchLatestWaWebVersion).mockResolvedValueOnce({
				version: [2, 3000, 0],
				isLatest: false,
				error: versionError,
			});
			const manager = createManager();
			const options = makeOptions();

			await manager.start(options);

			expect(mockLogger.warn).toHaveBeenCalledWith(
				"Could not fetch latest WhatsApp Web version; using bundled default",
				{ error: versionError },
			);
			expect(makeWASocket).toHaveBeenCalledWith(
				expect.objectContaining({
					version: [2, 3000, 0],
					auth: options.session.state,
				}),
			);
			expect(manager.isConnected()).toBe(true);
		});

		it("should skip start immediately when AbortSignal is already aborted", async () => {
			const controller = new AbortController();
			controller.abort();
			const manager = createManager();

			await manager.start(makeOptions({ signal: controller.signal }));

			expect(fetchLatestWaWebVersion).not.toHaveBeenCalled();
			expect(makeWASocket).not.toHaveBeenCalled();
			expect(manager.isConnected()).toBe(false);
		});

		it("should abort before creating socket if disconnect() is called during version fetch", async () => {
			let resolveVersion!: (val: { version: [number, number, number]; isLatest: boolean }) => void;
			vi.mocked(fetchLatestWaWebVersion).mockReturnValueOnce(
				new Promise((resolve) => {
					resolveVersion = resolve;
				}),
			);
			const manager = createManager();

			const startPromise = manager.start(makeOptions());
			manager.disconnect();
			resolveVersion({ version: [2, 3000, 1], isLatest: true });
			await startPromise;

			expect(makeWASocket).not.toHaveBeenCalled();
			expect(manager.isConnected()).toBe(false);
		});

		it("should close previous socket when start() is called again and ignore stale socket close", async () => {
			const firstSocket = createMockSocket();
			const secondSocket = createMockSocket();
			vi.mocked(makeWASocket)
				.mockReturnValueOnce(firstSocket as never)
				.mockReturnValueOnce(secondSocket as never);
			const manager = createManager();

			await manager.start(makeOptions());
			await manager.start(makeOptions());

			expect(firstSocket.end).toHaveBeenCalledWith(undefined);
			expect(manager.getSocket()).toBe(secondSocket);

			// Late close from replaced socket must not clobber active secondSocket
			await firstSocket.getProcessHandler()({
				"connection.update": {
					connection: "close",
					lastDisconnect: { error: new Error("stale") },
				},
			});

			expect(manager.getSocket()).toBe(secondSocket);
			expect(mockLogger.warn).not.toHaveBeenCalled();
		});

		it("should save credentials on creds.update and isolate saveCreds errors", async () => {
			const manager = createManager();
			const saveCreds = vi
				.fn()
				.mockResolvedValueOnce(undefined)
				.mockRejectedValueOnce(new Error("DB write failed"));

			await manager.start(
				makeOptions({
					session: {
						state: { creds: { registered: true } as never, keys: {} as never },
						saveCreds,
					},
				}),
			);

			await mockSocket.getProcessHandler()({ "creds.update": true });
			expect(saveCreds).toHaveBeenCalledTimes(1);

			await mockSocket.getProcessHandler()({ "creds.update": true });
			expect(mockLogger.error).toHaveBeenCalledWith("Failed to persist WhatsApp credentials", {
				error: expect.any(Error),
			});
		});

		it("should initiate pairing on qr only when device is unregistered", async () => {
			const manager = createManager();
			const pairSpy = vi.spyOn(mockPairingManager, "pair").mockResolvedValue("ABC1-23XY");

			await manager.start(makeOptions());
			await mockSocket.getProcessHandler()({
				"connection.update": { qr: "mock-qr-raw-data" },
			});
			expect(pairSpy).toHaveBeenCalledWith(mockSocket, "919876543210");

			pairSpy.mockClear();
			mockSocket.authState.creds.registered = true;
			await mockSocket.getProcessHandler()({
				"connection.update": { qr: "mock-qr-raw-data" },
			});
			expect(pairSpy).not.toHaveBeenCalled();
		});

		it("should log info when connection opens", async () => {
			const manager = createManager();
			await manager.start(makeOptions());

			await mockSocket.getProcessHandler()({
				"connection.update": { connection: "open" },
			});

			expect(mockLogger.info).toHaveBeenCalledWith("WhatsApp connection opened successfully");
		});

		it("should schedule reconnect after delay on transient close and retry with backoff if reconnect start rejects", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager({ reconnectDelayMs: 3_000, maxReconnectDelayMs: 60_000 });
				const startSpy = vi.spyOn(manager, "start");

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Connection lost", {
								statusCode: DisconnectReason.connectionLost,
							}),
						},
					},
				});

				expect(manager.isConnected()).toBe(false);
				expect(mockLogger.info).toHaveBeenCalledWith("Scheduling WhatsApp reconnect", {
					delayMs: 3_000,
				});

				startSpy.mockRejectedValueOnce(new Error("Network unreachable"));
				await vi.advanceTimersByTimeAsync(3_000);
				expect(startSpy).toHaveBeenCalledTimes(2);
				expect(mockLogger.error).toHaveBeenCalledWith("WhatsApp reconnect attempt failed", {
					error: expect.any(Error),
					attempt: 2,
					delayMs: 6_000,
				});

				await vi.advanceTimersByTimeAsync(6_000);
				expect(startSpy).toHaveBeenCalledTimes(3);
			} finally {
				vi.useRealTimers();
			}
		});

		it("should schedule immediate 0ms reconnect on restartRequired (515)", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager({ reconnectDelayMs: 3_000 });
				const startSpy = vi.spyOn(manager, "start");

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Restart required", {
								statusCode: DisconnectReason.restartRequired,
							}),
						},
					},
				});

				expect(mockLogger.info).toHaveBeenCalledWith("Scheduling WhatsApp reconnect", {
					delayMs: 0,
				});
				await vi.advanceTimersByTimeAsync(0);
				expect(startSpy).toHaveBeenCalledTimes(2);
			} finally {
				vi.useRealTimers();
			}
		});

		it("should purge session, NOT reconnect, and invoke onFatalDisconnect on loggedOut, logging purge failures", async () => {
			vi.useFakeTimers();
			try {
				const onFatalDisconnect = vi.fn();
				const manager = createManager({ onFatalDisconnect });
				const startSpy = vi.spyOn(manager, "start");
				const purgeSpy = vi.spyOn(mockSessionManager, "purgeSession");

				await manager.start(makeOptions());
				const loggedOutError = new Boom("Device logged out", {
					statusCode: DisconnectReason.loggedOut,
				});
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: loggedOutError },
					},
				});

				expect(manager.isConnected()).toBe(false);
				expect(purgeSpy).toHaveBeenCalledTimes(1);
				expect(onFatalDisconnect).toHaveBeenCalledWith("whatsapp-logged-out", loggedOutError);

				await vi.advanceTimersByTimeAsync(5_000);
				expect(startSpy).toHaveBeenCalledTimes(1);

				// Verify purge failure is logged cleanly
				const purgeError = new Error("Disk error");
				purgeSpy.mockRejectedValueOnce(purgeError);
				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Device logged out", { statusCode: DisconnectReason.loggedOut }),
						},
					},
				});
				expect(mockLogger.error).toHaveBeenCalledWith("Failed to purge session credentials", {
					error: purgeError,
				});
			} finally {
				vi.useRealTimers();
			}
		});

		it("should retry badSession (500), reset counter on open, and escalate after exhausting retries without purging", async () => {
			vi.useFakeTimers();
			try {
				const onFatalDisconnect = vi.fn();
				const manager = createManager({
					onFatalDisconnect,
					maxBadSessionRetries: 2,
					reconnectDelayMs: 1_000,
				});
				const startSpy = vi.spyOn(manager, "start");
				const boomError = new Boom("Stream Errored (ack)", {
					statusCode: DisconnectReason.badSession,
				});

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: boomError },
					},
				});

				expect(manager.isConnected()).toBe(false);
				expect(mockSessionManager.purgeSession).not.toHaveBeenCalled();
				expect(onFatalDisconnect).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(1_000);
				expect(startSpy).toHaveBeenCalledTimes(2);

				// Reopening resets badSession retry counter
				await mockSocket.getProcessHandler()({
					"connection.update": { connection: "open" },
				});

				// Two retries succeed; 3rd exhausts maxBadSessionRetries=2
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: boomError },
					},
				});
				await vi.advanceTimersByTimeAsync(1_000);
				expect(startSpy).toHaveBeenCalledTimes(3);

				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: boomError },
					},
				});
				await vi.advanceTimersByTimeAsync(2_000);
				expect(startSpy).toHaveBeenCalledTimes(4);

				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: boomError },
					},
				});

				expect(mockSessionManager.purgeSession).not.toHaveBeenCalled();
				expect(onFatalDisconnect).toHaveBeenCalledWith("whatsapp-bad-session", boomError);
				await vi.advanceTimersByTimeAsync(10_000);
				expect(startSpy).toHaveBeenCalledTimes(4);
			} finally {
				vi.useRealTimers();
			}
		});

		it("should forward Baileys warn and error logs through LoggerPort while suppressing trace/debug/info", async () => {
			const manager = createManager();
			await manager.start(makeOptions());

			const passedLogger = vi.mocked(makeWASocket).mock.calls[0][0].logger!;
			passedLogger.trace({ noisy: true }, "trace msg");
			passedLogger.debug({ noisy: true }, "debug msg");
			passedLogger.info({ noisy: true }, "info msg");
			expect(mockLogger.debug).not.toHaveBeenCalled();
			expect(mockLogger.info).not.toHaveBeenCalled();

			const streamErr = new Error("stream boom");
			passedLogger.error({ reasonNode: { tag: "ack" }, err: streamErr }, "stream errored out");
			expect(mockLogger.error).toHaveBeenCalledWith("stream errored out", {
				error: streamErr,
				reasonNode: { tag: "ack" },
			});

			passedLogger.warn("USync fetch yielded no results");
			expect(mockLogger.warn).toHaveBeenCalledWith("USync fetch yielded no results");

			passedLogger.warn("socket notice", "extra detail");
			expect(mockLogger.warn).toHaveBeenCalledWith("socket notice: extra detail");

			passedLogger.warn({});
			expect(mockLogger.warn).toHaveBeenCalledWith("Baileys socket log", undefined);

			passedLogger.warn(42);
			expect(mockLogger.warn).toHaveBeenCalledWith("42");

			const childLogger = passedLogger.child({ tag: "sub" });
			expect(mockLogger.child).toHaveBeenCalledWith({ tag: "sub" });
			childLogger.warn("child warning");
			expect(mockLogger.warn).toHaveBeenCalledWith("child warning");
		});

		it("should suppress reconnects when closed after disconnect() and cancel pending reconnect timers", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager();
				const startSpy = vi.spyOn(manager, "start");

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Connection lost", {
								statusCode: DisconnectReason.connectionLost,
							}),
						},
					},
				});

				manager.disconnect();

				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: { error: new Error("Stream closed") },
					},
				});
				expect(mockLogger.info).toHaveBeenCalledWith("WhatsApp connection closed during shutdown");

				await vi.advanceTimersByTimeAsync(5_000);
				expect(startSpy).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe("event subscriptions & fault isolation", () => {
		let mockSocket: ReturnType<typeof createMockSocket>;

		beforeEach(() => {
			mockSocket = createMockSocket(true);
			vi.mocked(makeWASocket).mockReturnValue(mockSocket as never);
		});

		it("should dispatch events to subscribed handlers and support unsubscribe", async () => {
			const manager = createManager();
			const handler1 = vi.fn().mockResolvedValue(undefined);
			const handler2 = vi.fn().mockResolvedValue(undefined);
			const unsubscribe1 = manager.subscribe("messages.upsert", handler1);
			manager.subscribe("messages.upsert", handler2);

			await manager.start(makeOptions());

			const eventPayload = { type: "notify" as const, messages: [] };
			await mockSocket.getProcessHandler()({ "messages.upsert": eventPayload });
			expect(handler1).toHaveBeenCalledWith(eventPayload);
			expect(handler2).toHaveBeenCalledWith(eventPayload);

			unsubscribe1();
			handler1.mockClear();
			handler2.mockClear();

			await mockSocket.getProcessHandler()({ "messages.upsert": eventPayload });
			expect(handler1).not.toHaveBeenCalled();
			expect(handler2).toHaveBeenCalledWith(eventPayload);
		});

		it("should execute multiple handlers concurrently without blocking sibling handlers", async () => {
			const manager = createManager();
			const executionOrder: string[] = [];
			let resolveSlow!: () => void;

			manager.subscribe("messages.upsert", async () => {
				executionOrder.push("slow-start");
				await new Promise<void>((resolve) => {
					resolveSlow = resolve;
				});
				executionOrder.push("slow-end");
			});
			manager.subscribe("messages.upsert", async () => {
				executionOrder.push("fast-start");
				executionOrder.push("fast-end");
			});

			await manager.start(makeOptions());

			const pending = mockSocket.getProcessHandler()({
				"messages.upsert": { type: "notify" as const, messages: [] },
			});
			expect(executionOrder).toEqual(["slow-start", "fast-start", "fast-end"]);

			resolveSlow();
			await pending;
			expect(executionOrder).toEqual(["slow-start", "fast-start", "fast-end", "slow-end"]);
		});

		it("should isolate async rejections and synchronous throws across handlers", async () => {
			const manager = createManager();
			const asyncErr = new Error("Async handler crash");
			const syncErr = new Error("Sync throw");
			const succeeding = vi.fn().mockResolvedValue(undefined);

			manager.subscribe("messages.upsert", vi.fn().mockRejectedValue(asyncErr));
			manager.subscribe(
				"messages.upsert",
				vi.fn().mockImplementation(() => {
					throw syncErr;
				}),
			);
			manager.subscribe("messages.upsert", succeeding);

			await manager.start(makeOptions());
			await mockSocket.getProcessHandler()({
				"messages.upsert": { type: "notify" as const, messages: [] },
			});

			expect(succeeding).toHaveBeenCalledTimes(1);
			expect(mockLogger.error).toHaveBeenCalledWith('Handler failed for event "messages.upsert"', {
				error: asyncErr,
				eventName: "messages.upsert",
			});
			expect(mockLogger.error).toHaveBeenCalledWith('Handler failed for event "messages.upsert"', {
				error: syncErr,
				eventName: "messages.upsert",
			});
		});
	});
});
