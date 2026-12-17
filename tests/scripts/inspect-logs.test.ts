import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	filterLogEntries,
	formatLogEntry,
	parseCliArgs,
	parseDurationMs,
	parseLogLine,
	parseSinceOption,
	runInspectLogs,
	type InspectLogsOptions,
} from "../../scripts/inspect-logs";

describe("inspect-logs helpers", () => {
	describe("parseDurationMs", () => {
		const cases: ReadonlyArray<readonly [string, number | null]> = [
			["30s", 30_000],
			["5m", 300_000],
			["2h", 7_200_000],
			["3d", 259_200_000],
			["invalid", null],
			["", null],
			["-5m", null],
		];

		it.each(cases)("parses %j -> %j", (input, expected) => {
			expect(parseDurationMs(input)).toBe(expected);
		});
	});

	describe("parseSinceOption", () => {
		const baseNow = 1730810000000;
		const iso = "2026-11-05T12:00:00.000Z";

		const cases: ReadonlyArray<readonly [string, number | null]> = [
			["5m", baseNow - 300_000],
			["1h", baseNow - 3_600_000],
			[iso, Date.parse(iso)],
			["not-a-date", null],
			["", null],
		];

		it.each(cases)("parses %j -> %j", (input, expected) => {
			expect(parseSinceOption(input, baseNow)).toBe(expected);
		});
	});

	describe("parseCliArgs", () => {
		it("defaults tail to 30 when not specified", () => {
			const opts = parseCliArgs([]);
			expect(opts.tail).toBe(30);
		});

		it("parses custom tail, dir, since, and boolean flags", () => {
			const opts = parseCliArgs([
				"-n",
				"50",
				"-d",
				"custom-logs",
				"--since",
				"15m",
				"-e",
				"-w",
				"-r",
				"--list",
			]);
			expect(opts.tail).toBe(50);
			expect(opts.dir).toBe("custom-logs");
			expect(opts.since).toBe("15m");
			expect(opts.errorsOnly).toBe(true);
			expect(opts.follow).toBe(true);
			expect(opts.raw).toBe(true);
			expect(opts.list).toBe(true);
		});

		it("allows tail of 0 to mean unbounded", () => {
			const opts = parseCliArgs(["-n", "0"]);
			expect(opts.tail).toBe(0);
		});

		it.each([
			["invalid tail string", ["-n", "abc"], /Invalid --tail/i],
			["negative tail", ["--tail=-1"], /Invalid --tail/i],
			["unknown flag", ["--unknown-flag"], Error],
			["missing flag value", ["-n"], Error],
		])("rejects %s", (_label, argv, pattern) => {
			expect(() => parseCliArgs(argv)).toThrow(pattern);
		});
	});

	describe("parseLogLine", () => {
		it("parses a valid NDJSON string into an object", () => {
			const line = '{"level":30,"time":1730810000000,"msg":"server started"}';
			const parsed = parseLogLine(line);
			expect(parsed).not.toBeNull();
			expect(parsed?.msg).toBe("server started");
			expect(parsed?.level).toBe(30);
		});

		it.each([
			'{"level":30,"time":1730810000000,"msg":"serv',
			"",
			"   ",
			"random text",
			"[]",
			'"just a string"',
		])("returns null for non-object or malformed line: %j", (line) => {
			expect(parseLogLine(line)).toBeNull();
		});
	});

	describe("filterLogEntries", () => {
		const baseEntries = [
			{ level: 20, time: 1000, msg: "connecting to db", context: { pool: 5 } },
			{ level: 30, time: 2000, msg: "user login", context: { user: "alice" } },
			{ level: 40, time: 3000, msg: "slow query warning", context: { queryTime: 450 } },
			{
				level: 50,
				time: 4000,
				msg: "db connection failed",
				err: { message: "timeout", stack: "Error: timeout\n  at db.ts:1" },
			},
		];

		it("filters by minimum log level", () => {
			const result = filterLogEntries(baseEntries, { level: "warn" });
			expect(result).toHaveLength(2);
			expect(result[0].msg).toBe("slow query warning");
			expect(result[1].msg).toBe("db connection failed");
		});

		it("filters by grep query matching message or context values", () => {
			const result = filterLogEntries(baseEntries, { grep: "alice" });
			expect(result).toHaveLength(1);
			expect(result[0].msg).toBe("user login");
		});

		it("filters by errorsOnly returning only entries with err/error payload", () => {
			const result = filterLogEntries(baseEntries, { errorsOnly: true });
			expect(result).toHaveLength(1);
			expect(result[0].msg).toBe("db connection failed");
		});

		it("limits output to the last N entries via tail", () => {
			const result = filterLogEntries(baseEntries, { tail: 2 });
			expect(result).toHaveLength(2);
			expect(result[0].msg).toBe("slow query warning");
			expect(result[1].msg).toBe("db connection failed");
		});

		it("filters entries by since timestamp", () => {
			const result = filterLogEntries(baseEntries, { sinceTimeMs: 2500 });
			expect(result).toHaveLength(2);
			expect(result[0].msg).toBe("slow query warning");
			expect(result[1].msg).toBe("db connection failed");
		});

		it("throws a clear error on invalid log level", () => {
			expect(() => filterLogEntries(baseEntries, { level: "verbose" })).toThrow(
				/Invalid log level/i,
			);
		});

		it("throws a clear error on invalid grep regex", () => {
			expect(() => filterLogEntries(baseEntries, { grep: "[unclosed" })).toThrow(
				/Invalid grep pattern/i,
			);
		});
	});

	describe("formatLogEntry", () => {
		it("formats standard log entry concisely", () => {
			const entry = {
				level: 30,
				time: 1730810000000,
				msg: "payment processed",
				orderId: "ord-123",
			};
			const formatted = formatLogEntry(entry);
			expect(formatted).toContain("[INFO]");
			expect(formatted).toContain("payment processed");
			expect(formatted).toContain('"orderId":"ord-123"');
		});

		it("formats error log entry with message and stack trace", () => {
			const entry = {
				level: 50,
				time: 1730810000000,
				msg: "unhandled rejection",
				err: {
					type: "DatabaseError",
					message: "connection pool exhausted",
					stack: "DatabaseError: connection pool exhausted\n    at Pool.connect (/app/db.ts:42)",
				},
			};
			const formatted = formatLogEntry(entry);
			expect(formatted).toContain("[ERROR]");
			expect(formatted).toContain("unhandled rejection");
			expect(formatted).toContain("Type: DatabaseError");
			expect(formatted).toContain("Error: connection pool exhausted");
			expect(formatted).toContain("at Pool.connect");
		});
	});

	describe("runInspectLogs", () => {
		let testDir: string;
		let testLog: string;

		beforeEach(() => {
			testDir = fs.mkdtempSync(path.join(os.tmpdir(), "iny-inspect-logs-"));
			testLog = path.join(testDir, "app-2026-11-05T10-00-00.log");
		});

		afterEach(() => {
			fs.rmSync(testDir, { recursive: true, force: true });
			vi.restoreAllMocks();
		});

		it("warns when nonempty malformed lines are encountered in log file", async () => {
			const content = [
				'{"level":30,"time":1730810000000,"msg":"valid log line"}',
				"corrupted non-json line",
				'{"level":40,"time":1730810001000,"msg":"valid warning"}',
			].join("\n");
			fs.writeFileSync(testLog, content, "utf-8");

			const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
			vi.spyOn(console, "log").mockImplementation(() => {});

			await runInspectLogs({ file: testLog });

			expect(warnSpy).toHaveBeenCalledWith(
				expect.stringContaining("Skipped 1 malformed log line(s)"),
			);
		});

		it("respects custom log directory in options", async () => {
			const content = '{"level":30,"time":1730810000000,"msg":"custom dir entry"}';
			fs.writeFileSync(testLog, content, "utf-8");

			const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

			await runInspectLogs({ dir: testDir });

			expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("custom dir entry"));
		});

		it("prints raw JSON lines when raw option is true", async () => {
			const rawLine = '{"level":30,"time":1730810000000,"msg":"raw entry"}';
			fs.writeFileSync(testLog, rawLine, "utf-8");

			const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

			await runInspectLogs({ file: testLog, raw: true });

			expect(logSpy).toHaveBeenCalledWith(rawLine);
		});

		it("lists session log files sorted descending and skips non-log entries", async () => {
			fs.writeFileSync(path.join(testDir, "app-2026-11-04T10-00-00.log"), "", "utf-8");
			fs.writeFileSync(path.join(testDir, "app-2026-11-05T10-00-00.log"), "", "utf-8");
			fs.writeFileSync(path.join(testDir, "notes.txt"), "", "utf-8");
			fs.mkdirSync(path.join(testDir, "app-subdir.log"));

			const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

			await runInspectLogs({ dir: testDir, list: true });

			const output = logSpy.mock.calls.map((c) => String(c[0]));
			expect(output[0]).toContain("(2)");
			expect(output[1]).toContain("app-2026-11-05T10-00-00.log");
			expect(output[2]).toContain("app-2026-11-04T10-00-00.log");
			expect(output.join("\n")).not.toContain("notes.txt");
			expect(output.join("\n")).not.toContain("app-subdir.log");
		});

		it("logs a not-found message when no log file exists", async () => {
			const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

			await runInspectLogs({ file: path.join(testDir, "missing.log") });

			expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Log file not found"));
		});

		it("throws a clear error on invalid --since and does not mutate caller options", async () => {
			fs.writeFileSync(testLog, '{"level":30,"time":1730810000000,"msg":"ok"}', "utf-8");
			await expect(runInspectLogs({ file: testLog, since: "bogus" })).rejects.toThrow(
				/Invalid --since/i,
			);

			vi.spyOn(console, "log").mockImplementation(() => {});
			const options: InspectLogsOptions = { file: testLog, since: "5m" };
			await runInspectLogs(options);
			expect(options.sinceTimeMs).toBeUndefined();
		});
	});
});
