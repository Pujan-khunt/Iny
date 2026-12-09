import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { LoggerPort } from "../../src/core/ports/LoggerPort";
import {
	ApplicationLifecycle,
	type FatalProcessEvent,
	type ProcessEmitter,
	type ShutdownStep,
	type StartupStep,
} from "../../src/runtime/ApplicationLifecycle";

/**
 * Creates a manually controllable Promise so tests can pause an async step mid-execution
 * and trigger concurrent events (such as a shutdown signal) before resolving it.
 */
function createDeferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((res) => {
		resolve = res;
	});
	return { promise, resolve };
}

interface TestLifecycleOverrides {
	startupSteps?: StartupStep[];
	shutdownSteps?: ShutdownStep[];
	shutdownSignals?: readonly NodeJS.Signals[];
	fatalEvents?: readonly FatalProcessEvent[];
	processEmitter?: ProcessEmitter;
}

function createTestLifecycle(overrides: TestLifecycleOverrides = {}) {
	const flush = vi.fn().mockResolvedValue(undefined);
	const logger = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: vi.fn(),
	} satisfies LoggerPort;

	const exit = vi.fn();
	const startupSteps = overrides.startupSteps ?? [{ name: "boot", run: vi.fn() }];
	const shutdownSteps = overrides.shutdownSteps ?? [{ name: "cleanup", run: vi.fn() }];

	const lifecycle = new ApplicationLifecycle({
		logger,
		startupSteps,
		shutdownSteps,
		exit,
		flushLogs: flush,
		shutdownSignals: overrides.shutdownSignals,
		fatalEvents: overrides.fatalEvents,
		processEmitter: overrides.processEmitter,
	});

	return { lifecycle, logger, flush, exit, startupSteps, shutdownSteps };
}

describe("ApplicationLifecycle", () => {
	describe("startup", () => {
		it("runs startup steps in order, passes an active AbortSignal, and ignores duplicate start calls", async () => {
			const executionOrder: string[] = [];
			let receivedSignal: AbortSignal | undefined;

			const { lifecycle, logger } = createTestLifecycle({
				startupSteps: [
					{
						name: "step-1",
						run: async (signal) => {
							receivedSignal = signal;
							expect(signal.aborted).toBe(false);
							executionOrder.push("step-1");
						},
					},
					{
						name: "step-2",
						run: () => {
							executionOrder.push("step-2");
						},
					},
				],
			});

			await lifecycle.start();
			await lifecycle.start();

			expect(executionOrder).toEqual(["step-1", "step-2"]);
			expect(receivedSignal).toBeInstanceOf(AbortSignal);
			expect(logger.info).toHaveBeenCalledWith("Starting step: step-1");
			expect(logger.info).toHaveBeenCalledWith("Starting step: step-2");
			expect(logger.info).toHaveBeenCalledWith("Application started");
			expect(logger.info).toHaveBeenCalledTimes(3);
		});

		it("aborts the startup signal and skips remaining steps when shutdown occurs mid-boot", async () => {
			const firstStep = createDeferred();
			let signalDuringFirstStep!: AbortSignal;
			const secondStepRun = vi.fn();

			const { lifecycle, logger } = createTestLifecycle({
				startupSteps: [
					{
						name: "slow-step",
						run: (signal) => {
							signalDuringFirstStep = signal;
							return firstStep.promise;
						},
					},
					{ name: "skipped-step", run: secondStepRun },
				],
			});

			const starting = lifecycle.start();
			expect(signalDuringFirstStep.aborted).toBe(false);

			const shuttingDown = lifecycle.shutdown("SIGTERM");
			expect(signalDuringFirstStep.aborted).toBe(true);

			firstStep.resolve();
			await Promise.all([starting, shuttingDown]);

			expect(secondStepRun).not.toHaveBeenCalled();
			expect(logger.info).not.toHaveBeenCalledWith("Application started");
		});

		it("does not run startup steps if shutdown already ran first", async () => {
			const stepRun = vi.fn();
			const { lifecycle } = createTestLifecycle({
				startupSteps: [{ name: "step-1", run: stepRun }],
			});

			await lifecycle.shutdown("SIGTERM");
			await lifecycle.start();

			expect(stepRun).not.toHaveBeenCalled();
		});

		it("propagates startup step errors to the caller", async () => {
			const bootError = new Error("migration failed");
			const afterErrorRun = vi.fn();
			const { lifecycle } = createTestLifecycle({
				startupSteps: [
					{
						name: "failing-step",
						run: async () => {
							throw bootError;
						},
					},
					{ name: "after-error", run: afterErrorRun },
				],
			});

			await expect(lifecycle.start()).rejects.toBe(bootError);
			expect(afterErrorRun).not.toHaveBeenCalled();
		});
	});

	describe("shutdown and fatal handling", () => {
		it("runs shutdown steps in order, flushes logs before exit, and stays idempotent", async () => {
			const events: string[] = [];
			const firstCleanup = createDeferred();

			const { lifecycle, flush, exit } = createTestLifecycle({
				shutdownSteps: [
					{
						name: "close-socket",
						run: () => {
							events.push("close-socket");
							return firstCleanup.promise;
						},
					},
					{
						name: "close-db",
						run: async () => {
							events.push("close-db");
						},
					},
				],
			});

			flush.mockImplementation(async () => {
				events.push("flush");
			});
			exit.mockImplementation(() => {
				events.push("exit");
			});

			const firstShutdown = lifecycle.shutdown("SIGTERM");
			await lifecycle.shutdown("SIGINT");

			expect(events).toEqual(["close-socket"]);
			expect(exit).not.toHaveBeenCalled();

			firstCleanup.resolve();
			await firstShutdown;

			expect(events).toEqual(["close-socket", "close-db", "flush", "exit"]);
			expect(exit).toHaveBeenCalledExactlyOnceWith(0);
		});

		it("continues running remaining cleanup steps and exits even if a step or flush fails", async () => {
			const syncFailure = new Error("sync failure");
			const asyncFailure = new Error("async failure");
			const finalCleanup = vi.fn();

			const { lifecycle, logger, flush, exit } = createTestLifecycle({
				shutdownSteps: [
					{
						name: "sync-boom",
						run: () => {
							throw syncFailure;
						},
					},
					{
						name: "async-boom",
						run: async () => {
							throw asyncFailure;
						},
					},
					{
						name: "final-step",
						run: finalCleanup,
					},
				],
			});

			// shutdown() intentionally swallows flush failures so exit() is never blocked.
			// We verify this indirectly by confirming shutdown() resolves without throwing and calls exit(2).
			flush.mockRejectedValue(new Error("disk full"));

			await lifecycle.shutdown("SIGTERM", 2);

			expect(logger.error).toHaveBeenCalledWith("Shutdown step failed: sync-boom", {
				error: syncFailure,
			});
			expect(logger.error).toHaveBeenCalledWith("Shutdown step failed: async-boom", {
				error: asyncFailure,
			});
			expect(finalCleanup).toHaveBeenCalledTimes(1);
			expect(exit).toHaveBeenCalledExactlyOnceWith(2);
		});

		it("normalizes non-Error values in fatal(), logs fatal, shuts down, and exits with code 1", async () => {
			const cleanupRun = vi.fn();
			const { lifecycle, logger, exit } = createTestLifecycle({
				shutdownSteps: [{ name: "cleanup", run: cleanupRun }],
			});

			await lifecycle.fatal("startup", "plain string failure");

			expect(logger.fatal).toHaveBeenCalledWith("Fatal error (startup)", {
				error: expect.objectContaining({ message: "plain string failure" }),
			});
			expect(cleanupRun).toHaveBeenCalledTimes(1);
			expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		});

		it("preserves original Error instances in fatal()", async () => {
			const originalError = new Error("boom");
			const { lifecycle, logger, exit } = createTestLifecycle();

			await lifecycle.fatal("Uncaught exception", originalError);

			expect(logger.fatal).toHaveBeenCalledWith("Fatal error (Uncaught exception)", {
				error: originalError,
			});
			expect(exit).toHaveBeenCalledExactlyOnceWith(1);
		});
	});

	describe("attachSignalHandlers", () => {
		it("routes configured OS signals to shutdown(0) and automatically detaches on shutdown", async () => {
			const fakeProcess = new EventEmitter();
			const { lifecycle, exit } = createTestLifecycle({
				processEmitter: fakeProcess,
				shutdownSignals: ["SIGTERM"],
				fatalEvents: [],
			});

			lifecycle.attachSignalHandlers();
			expect(fakeProcess.listenerCount("SIGTERM")).toBe(1);

			fakeProcess.emit("SIGTERM");
			// Signal listeners invoke `void this.shutdown(...)`, so we wait for async teardown to call exit().
			await vi.waitFor(() => {
				expect(exit).toHaveBeenCalledWith(0);
			});

			expect(fakeProcess.listenerCount("SIGTERM")).toBe(0);
		});

		it("routes configured fatal process events to fatal(1) and automatically detaches on shutdown", async () => {
			const fakeProcess = new EventEmitter();
			const { lifecycle, logger, exit } = createTestLifecycle({
				processEmitter: fakeProcess,
				shutdownSignals: [],
				fatalEvents: [{ event: "unhandledRejection", reason: "Custom rejection" }],
			});

			lifecycle.attachSignalHandlers();
			expect(fakeProcess.listenerCount("unhandledRejection")).toBe(1);

			fakeProcess.emit("unhandledRejection", "bad promise");
			// Fatal listeners invoke `void this.fatal(...)`, so we wait for async teardown to call exit().
			await vi.waitFor(() => {
				expect(exit).toHaveBeenCalledWith(1);
			});
			expect(logger.fatal).toHaveBeenCalledWith("Fatal error (Custom rejection)", {
				error: expect.objectContaining({ message: "bad promise" }),
			});

			expect(fakeProcess.listenerCount("unhandledRejection")).toBe(0);
		});
	});
});
