import { describe, it, expect, vi, beforeEach } from "vitest";
import { Boom } from "@hapi/boom";
import makeWASocket, { DisconnectReason, fetchLatestWaWebVersion } from "@whiskeysockets/baileys";
import {
	BaileysConnectionManager,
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

	function createManager(reconnectDelayMs?: number): BaileysConnectionManager {
		return new BaileysConnectionManager(
			mockLogger,
			mockPairingManager,
			mockSessionManager,
			reconnectDelayMs !== undefined ? { reconnectDelayMs } : undefined,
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

		it("should recommend scheduled reconnect on transient connectionLost (408)", () => {
			const manager = createManager(5_000);
			const boomError = new Boom("Connection lost", {
				statusCode: DisconnectReason.connectionLost,
			});

			const result = manager.handleConnectionClose(boomError);
			expect(result).toEqual({ shouldReconnect: true, purgeSession: false, delayMs: 5_000 });
			expect(mockLogger.warn).toHaveBeenCalledWith(
				"WhatsApp connection closed. Attempting reconnect.",
				{ error: boomError, statusCode: DisconnectReason.connectionLost },
			);
		});

		it("should recommend session purge and NO reconnect on DisconnectReason.loggedOut (401)", () => {
			const manager = createManager();
			const boomError = new Boom("Device logged out", {
				statusCode: DisconnectReason.loggedOut,
			});

			const result = manager.handleConnectionClose(boomError);
			expect(result).toEqual({ shouldReconnect: false, purgeSession: true });
			expect(mockLogger.fatal).toHaveBeenCalledWith(
				"WhatsApp session was logged out by the device. Credential purge required.",
			);
		});

		it("should log fatal error and abort reconnect without purge on DisconnectReason.badSession (500)", () => {
			const manager = createManager();
			const boomError = new Boom("Bad session", {
				statusCode: DisconnectReason.badSession,
			});

			const result = manager.handleConnectionClose(boomError);
			expect(result).toEqual({ shouldReconnect: false, purgeSession: false });
			expect(mockLogger.fatal).toHaveBeenCalledWith(
				"WhatsApp session corrupted or invalid (badSession). Manual restart required.",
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
					{ error: err },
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

		it("should schedule reconnect after delay on transient close and retry if reconnect start rejects", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager(3_000);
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
				});

				await vi.advanceTimersByTimeAsync(3_000);
				expect(startSpy).toHaveBeenCalledTimes(3);
			} finally {
				vi.useRealTimers();
			}
		});

		it("should schedule immediate 0ms reconnect on restartRequired (515)", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager(3_000);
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

		it("should purge session and NOT reconnect on loggedOut, logging purge failures", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager();
				const startSpy = vi.spyOn(manager, "start");
				const purgeSpy = vi.spyOn(mockSessionManager, "purgeSession");

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Device logged out", { statusCode: DisconnectReason.loggedOut }),
						},
					},
				});

				expect(manager.isConnected()).toBe(false);
				expect(purgeSpy).toHaveBeenCalledTimes(1);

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

		it("should NOT reconnect or purge session on badSession", async () => {
			vi.useFakeTimers();
			try {
				const manager = createManager();
				const startSpy = vi.spyOn(manager, "start");

				await manager.start(makeOptions());
				await mockSocket.getProcessHandler()({
					"connection.update": {
						connection: "close",
						lastDisconnect: {
							error: new Boom("Bad session", { statusCode: DisconnectReason.badSession }),
						},
					},
				});

				expect(manager.isConnected()).toBe(false);
				expect(mockSessionManager.purgeSession).not.toHaveBeenCalled();

				await vi.advanceTimersByTimeAsync(5_000);
				expect(startSpy).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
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
