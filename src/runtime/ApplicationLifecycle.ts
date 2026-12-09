/**
 * Process lifecycle state machine (`idle` -> `running` -> `shutting_down`).
 * Coordinates ordered startup steps, AbortSignal cancellation, idempotent teardown, and OS
 * signal/fatal crash handling without owning domain or adapter details.
 */

import type { LoggerPort } from "../core/ports/LoggerPort";

/**
 * Single ordered boot step executed during `ApplicationLifecycle.start()`.
 */
export interface StartupStep {
	readonly name: string;
	readonly run: (signal: AbortSignal) => void | Promise<void>;
}

/**
 * Single ordered cleanup step executed best-effort during `ApplicationLifecycle.shutdown()`.
 */
export interface ShutdownStep {
	readonly name: string;
	readonly run: () => void | Promise<void>;
}

/**
 * Fatal Node.js process event mapped to a human-readable shutdown reason.
 */
export interface FatalProcessEvent {
	readonly event: "uncaughtException" | "unhandledRejection";
	readonly reason: string;
}

/**
 * `EventEmitter` contract for `process`, satisfied by both Node's global `process`
 * and `EventEmitter` instances used in unit tests.
 */
export interface ProcessEmitter {
	on(event: string, listener: (...args: unknown[]) => void): unknown;
	off(event: string, listener: (...args: unknown[]) => void): unknown;
}

/**
 * Dependencies and lifecycle steps injected into `ApplicationLifecycle`.
 */
export interface ApplicationLifecycleOptions {
	readonly logger: LoggerPort;
	readonly startupSteps: readonly StartupStep[];
	readonly shutdownSteps: readonly ShutdownStep[];
	readonly exit: (code: number) => void;
	readonly flushLogs?: () => Promise<void>;
	readonly shutdownSignals?: readonly NodeJS.Signals[];
	readonly fatalEvents?: readonly FatalProcessEvent[];
	readonly processEmitter?: ProcessEmitter;
}

type LifecycleState = "idle" | "running" | "shutting_down";

const DEFAULT_SHUTDOWN_SIGNALS: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];

const DEFAULT_FATAL_EVENTS: readonly FatalProcessEvent[] = [
	{ event: "uncaughtException", reason: "Uncaught exception" },
	{ event: "unhandledRejection", reason: "Unhandled promise rejection" },
];

/**
 * Isolates process boot, shutdown, and signal handling from concrete adapter wiring
 * so the lifecycle state machine stays deterministic and unit-testable.
 */
export class ApplicationLifecycle {
	private state: LifecycleState = "idle";
	private readonly startupAbort = new AbortController();
	private readonly detachListeners: Array<() => void> = [];
	private readonly logger: LoggerPort;
	private readonly startupSteps: readonly StartupStep[];
	private readonly shutdownSteps: readonly ShutdownStep[];
	private readonly exit: (code: number) => void;
	private readonly flushLogs?: () => Promise<void>;
	private readonly shutdownSignals: readonly NodeJS.Signals[];
	private readonly fatalEvents: readonly FatalProcessEvent[];
	/** `EventEmitter` for `process` used to subscribe and detach signal/fatal handlers. */
	private readonly processEmitter: ProcessEmitter;

	/**
	 * Constructs the lifecycle coordinator with ordered steps, logger, exit callback,
	 * and optional signal/event overrides for inversion of control.
	 */
	constructor(options: ApplicationLifecycleOptions) {
		this.logger = options.logger;
		this.startupSteps = options.startupSteps;
		this.shutdownSteps = options.shutdownSteps;
		this.exit = options.exit;
		this.flushLogs = options.flushLogs;
		this.shutdownSignals = options.shutdownSignals ?? DEFAULT_SHUTDOWN_SIGNALS;
		this.fatalEvents = options.fatalEvents ?? DEFAULT_FATAL_EVENTS;
		this.processEmitter = options.processEmitter ?? process;
	}

	/**
	 * Executes startup steps sequentially, stopping immediately if shutdown begins mid-boot.
	 * Duplicate calls after startup begins are ignored.
	 */
	async start(): Promise<void> {
		if (this.state !== "idle") {
			return;
		}
		this.state = "running";

		for (const step of this.startupSteps) {
			// Check before every step because an async step may have yielded to a shutdown signal.
			if (this.state !== "running") {
				return;
			}
			this.logger.info(`Starting step: ${step.name}`);
			await step.run(this.startupAbort.signal);
		}

		if (this.state === "running") {
			this.logger.info("Application started");
		}
	}

	/**
	 * Runs best-effort cleanup steps once, flushes buffered logs, and terminates the process.
	 * @param reason Human-readable reason logged for observability.
	 * @param exitCode Process exit code passed to the injected `exit` callback (defaults to `0`).
	 */
	async shutdown(reason: string, exitCode = 0): Promise<void> {
		if (this.state === "shutting_down") {
			return;
		}
		this.state = "shutting_down";
		this.startupAbort.abort();
		this.logger.info(`Shutting down (${reason})...`);

		for (const step of this.shutdownSteps) {
			try {
				await step.run();
			} catch (error) {
				this.logger.error(`Shutdown step failed: ${step.name}`, { error });
			}
		}

		try {
			await this.flushLogs?.();
		} catch {
			// Ignore flush failures so process exit is never blocked.
		}

		for (const detach of this.detachListeners) {
			detach();
		}
		// Clear stored listener references after detaching so they cannot run again and can be garbage-collected.
		this.detachListeners.length = 0;

		this.exit(exitCode);
	}

	/**
	 * Normalizes any thrown or rejected value to an `Error`, logs it at fatal level,
	 * and triggers graceful shutdown with exit code `1`.
	 */
	async fatal(reason: string, error: unknown): Promise<void> {
		const normalizedError = error instanceof Error ? error : new Error(String(error));
		this.logger.fatal(`Fatal error (${reason})`, { error: normalizedError });
		await this.shutdown(reason, 1);
	}

	/**
	 * Registers OS signal and fatal process-error listeners on `processEmitter` (defaults to `process`),
	 * storing detach callbacks so `shutdown()` automatically cleans up every listener.
	 */
	attachSignalHandlers(): void {
		this.shutdownSignals.forEach((signal) => {
			const onSignal = (): void => {
				void this.shutdown(signal);
			};
			this.processEmitter.on(signal, onSignal);
			this.detachListeners.push(() => this.processEmitter.off(signal, onSignal));
		});

		this.fatalEvents.forEach(({ event, reason }) => {
			const onFatal = (error: unknown): void => {
				void this.fatal(reason, error);
			};
			this.processEmitter.on(event, onFatal);
			this.detachListeners.push(() => this.processEmitter.off(event, onFatal));
		});
	}
}
