/**
 * Pino-backed outbound adapter implementing `LoggerPort`.
 * Translates library-agnostic `context.error` entries to Pino's `err` serializer key, keeps the
 * constructor inert while bootstrapping file logs in `createFromConfig`, and exposes `flush()` off the port.
 */

import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import type { LogContext, LoggerPort } from "../../../core/ports/LoggerPort";
import { LogFileManager } from "./LogFileManager";

export type LogLevel = "debug" | "info" | "warn" | "error" | "fatal";

export interface PinoLoggerAdapterOptions {
	readonly level: LogLevel;
	readonly toFile?: boolean;
	readonly logFilePath?: string;
	readonly prettyConsole?: boolean;
}

export interface LoggerRuntimeConfig {
	readonly LOG_LEVEL: LogLevel;
	readonly LOG_TO_FILE: boolean;
	readonly LOG_DIR: string;
	readonly LOG_RETENTION_DAYS: number;
	readonly LOG_PRETTY_CONSOLE: boolean;
}

export class PinoLoggerAdapter implements LoggerPort {
	private readonly level: LogLevel;
	private readonly pino: pino.Logger;
	private readonly fileStream?: fs.WriteStream;

	constructor(level: LogLevel = "info", baseLogger?: pino.Logger, fileStream?: fs.WriteStream) {
		this.level = level;
		this.pino = baseLogger ?? pino({ level });
		this.fileStream = fileStream;
	}

	/** Flushes and closes the root adapter's file stream idempotently during shutdown. */
	async flush(): Promise<void> {
		const stream = this.fileStream;
		if (!stream || stream.writableEnded || stream.destroyed) {
			return;
		}

		await new Promise<void>((resolve) => {
			let settled = false;
			const finish = (): void => {
				if (settled) return;
				settled = true;
				stream.off("finish", finish);
				stream.off("error", finish);
				stream.off("close", finish);
				resolve();
			};

			stream.once("finish", finish);
			stream.once("error", finish);
			stream.once("close", finish);
			stream.end();
		});
	}

	/** Bootstraps file log retention/session setup eagerly so startup wiring can log immediately. */
	static createFromConfig(config: LoggerRuntimeConfig): PinoLoggerAdapter {
		let logFilePath: string | undefined;
		if (config.LOG_TO_FILE) {
			const manager = new LogFileManager(config.LOG_DIR, config.LOG_RETENTION_DAYS);
			manager.pruneOldLogs();
			logFilePath = manager.initializeSession().logFilePath;
		}

		return PinoLoggerAdapter.createWithMultistream({
			level: config.LOG_LEVEL,
			toFile: config.LOG_TO_FILE,
			logFilePath,
			prettyConsole: config.LOG_PRETTY_CONSOLE,
		});
	}

	/** Creates a multistream Pino adapter writing to console and optionally an NDJSON log file. */
	static createWithMultistream(options: PinoLoggerAdapterOptions): PinoLoggerAdapter {
		const streams: pino.StreamEntry[] = [];
		const consoleStream = PinoLoggerAdapter.resolveConsoleStream(options.prettyConsole);
		streams.push({ stream: consoleStream, level: options.level });

		let fileStream: fs.WriteStream | undefined;
		if (options.toFile && options.logFilePath) {
			const dir = path.dirname(options.logFilePath);
			fs.mkdirSync(dir, { recursive: true });
			fileStream = fs.createWriteStream(options.logFilePath, { flags: "a" });
			// Prevent unhandled async WriteStream errors (e.g. disk full) from crashing the process.
			fileStream.on("error", () => {});
			streams.push({ stream: fileStream, level: options.level });
		}

		const multi = pino.multistream(streams);
		const baseLogger = pino({ level: options.level }, multi);
		return new PinoLoggerAdapter(options.level, baseLogger, fileStream);
	}

	private static resolveConsoleStream(prettyConsole?: boolean): NodeJS.WritableStream {
		if (!prettyConsole) return process.stdout;
		try {
			// pino-pretty is an optional devDependency, so production environments fall back to stdout JSON.
			// eslint-disable-next-line @typescript-eslint/no-require-imports
			const buildPretty = require("pino-pretty");
			return buildPretty({ colorize: true });
		} catch {
			return process.stdout;
		}
	}

	debug(message: string, context?: LogContext): void {
		this.emit("debug", message, context);
	}

	info(message: string, context?: LogContext): void {
		this.emit("info", message, context);
	}

	warn(message: string, context?: LogContext): void {
		this.emit("warn", message, context);
	}

	error(message: string, context?: LogContext): void {
		this.emit("error", message, context);
	}

	fatal(message: string, context?: LogContext): void {
		this.emit("fatal", message, context);
	}

	private emit(level: LogLevel, message: string, context?: LogContext): void {
		if (context === undefined) {
			this.pino[level](message);
			return;
		}
		if (context.error !== undefined) {
			const { error, ...rest } = context;
			this.pino[level]({ ...rest, err: error }, message);
			return;
		}
		this.pino[level](context, message);
	}

	/** Creates a scoped child logger without transferring `fileStream` flush ownership. */
	child(bindings: LogContext): LoggerPort {
		return new PinoLoggerAdapter(this.level, this.pino.child(bindings));
	}
}
