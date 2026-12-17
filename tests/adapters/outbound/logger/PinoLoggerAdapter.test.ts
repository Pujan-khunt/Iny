import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import pino from "pino";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
	PinoLoggerAdapter,
	type LogLevel,
} from "../../../../src/adapters/outbound/logger/PinoLoggerAdapter";

describe("PinoLoggerAdapter", () => {
	let logs: Record<string, unknown>[];
	let adapter: PinoLoggerAdapter;

	const setupLogger = (level: LogLevel = "debug") => {
		logs = [];
		const stream = new Writable({
			write(chunk, _encoding, callback) {
				logs.push(JSON.parse(chunk.toString()));
				callback();
			},
		});
		const basePino = pino({ level }, stream);
		adapter = new PinoLoggerAdapter(level, basePino);
	};

	beforeEach(() => {
		setupLogger("debug");
	});

	const levelCases: ReadonlyArray<{ readonly method: LogLevel; readonly pinoLevel: number }> = [
		{ method: "debug", pinoLevel: 20 },
		{ method: "info", pinoLevel: 30 },
		{ method: "warn", pinoLevel: 40 },
		{ method: "error", pinoLevel: 50 },
		{ method: "fatal", pinoLevel: 60 },
	];

	it.each(levelCases)(
		"emits $method logs for message-only, context, and translated error branches",
		({ method, pinoLevel }) => {
			adapter[method]("plain message");
			adapter[method]("context message", { component: "test", attempt: 2 });
			adapter[method]("error message", {
				error: new Error("boom"),
				component: "db",
			});

			expect(logs).toHaveLength(3);

			expect(logs[0].level).toBe(pinoLevel);
			expect(logs[0].msg).toBe("plain message");
			expect(logs[0].err).toBeUndefined();

			expect(logs[1].level).toBe(pinoLevel);
			expect(logs[1].msg).toBe("context message");
			expect(logs[1].component).toBe("test");
			expect(logs[1].attempt).toBe(2);
			expect(logs[1].err).toBeUndefined();

			expect(logs[2].level).toBe(pinoLevel);
			expect(logs[2].msg).toBe("error message");
			expect(logs[2].component).toBe("db");
			expect(logs[2].error).toBeUndefined();
			const err = logs[2].err as Record<string, unknown>;
			expect(err.message).toBe("boom");
			expect(err.stack).toBeDefined();
		},
	);

	it("ensures context.error takes precedence if context also contains an err key", () => {
		adapter.error("Operation failed", {
			error: new Error("Explicit failure"),
			err: "shadowed value",
			attempt: 1,
		});

		expect(logs).toHaveLength(1);
		expect(logs[0].attempt).toBe(1);
		expect(logs[0].error).toBeUndefined();
		expect((logs[0].err as Record<string, unknown>).message).toBe("Explicit failure");
	});

	it("propagates bindings and translates error on child loggers", () => {
		const childLogger = adapter.child({ correlationId: "corr-999" });
		childLogger.error("Child failure", {
			error: new Error("child boom"),
			extra: "data",
		});

		expect(logs).toHaveLength(1);
		expect(logs[0].msg).toBe("Child failure");
		expect(logs[0].correlationId).toBe("corr-999");
		expect(logs[0].extra).toBe("data");
		expect((logs[0].err as Record<string, unknown>).message).toBe("child boom");
	});

	it("treats flush() as a no-op when no file stream is attached", async () => {
		await expect(adapter.flush()).resolves.toBeUndefined();
	});

	describe("file logging and flush lifecycle", () => {
		let testDir: string;

		beforeEach(() => {
			testDir = fs.mkdtempSync(path.join(os.tmpdir(), "pino-logger-test-"));
		});

		afterEach(() => {
			if (fs.existsSync(testDir)) {
				fs.rmSync(testDir, { recursive: true, force: true });
			}
		});

		it("writes newline-delimited JSON to target file, flushes idempotently, and isolates child flush ownership", async () => {
			const logFile = path.join(testDir, "nested", "test.log");
			const multiAdapter = PinoLoggerAdapter.createWithMultistream({
				level: "info",
				toFile: true,
				logFilePath: logFile,
				prettyConsole: false,
			});

			multiAdapter.info("root event", { component: "auth" });
			const child = multiAdapter.child({ module: "worker" }) as PinoLoggerAdapter;
			// Child loggers do not own the root fileStream, so child.flush() must not close root writes.
			await child.flush();
			child.warn("child warning", { error: new Error("boom") });

			await multiAdapter.flush();
			await expect(multiAdapter.flush()).resolves.toBeUndefined();

			const lines = fs
				.readFileSync(logFile, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as Record<string, unknown>);

			expect(lines).toHaveLength(2);
			expect(lines[0].msg).toBe("root event");
			expect(lines[0].component).toBe("auth");
			expect(lines[1].msg).toBe("child warning");
			expect(lines[1].module).toBe("worker");
			expect((lines[1].err as Record<string, unknown>).message).toBe("boom");
		});

		it("creates session log file and writes NDJSON when createFromConfig enables LOG_TO_FILE", async () => {
			const configAdapter = PinoLoggerAdapter.createFromConfig({
				LOG_LEVEL: "info",
				LOG_TO_FILE: true,
				LOG_DIR: testDir,
				LOG_RETENTION_DAYS: 7,
				LOG_PRETTY_CONSOLE: false,
			});

			configAdapter.info("config boot test");
			await configAdapter.flush();

			const logFiles = fs
				.readdirSync(testDir)
				.filter((file) => file.startsWith("app-") && file.endsWith(".log"));
			expect(logFiles).toHaveLength(1);
			const content = fs.readFileSync(path.join(testDir, logFiles[0]), "utf-8").trim();
			expect(JSON.parse(content).msg).toBe("config boot test");
		});
	});
});
