/**
 * Standalone CLI viewer and live follower for Iny's Pino NDJSON session logs.
 * Parses CLI flags, resolves the target log file via `LogFileManager`, and filters or formats
 * entries without loading runtime app configuration or mutating log files.
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { parseArgs } from "node:util";
import { LogFileManager } from "../src/adapters/outbound/logger/LogFileManager";

export interface LogFilterOptions {
	readonly level?: string;
	readonly sinceTimeMs?: number;
	readonly grep?: string;
	readonly errorsOnly?: boolean;
	readonly tail?: number;
}

export interface InspectLogsOptions extends LogFilterOptions {
	readonly file?: string;
	readonly dir?: string;
	readonly follow?: boolean;
	readonly raw?: boolean;
	readonly list?: boolean;
	readonly since?: string;
}

interface CompiledLogFilter {
	readonly minLevelWeight: number;
	readonly sinceTimeMs?: number;
	readonly errorsOnly: boolean;
	readonly grepRegex: RegExp | null;
}

const DEFAULT_TAIL_LIMIT = 30;
const FOLLOW_POLL_INTERVAL_MS = 250;
const ERROR_LEVEL_THRESHOLD = 50;
const DEFAULT_LEVEL_NUM = 30;

const LEVEL_WEIGHTS: Readonly<Record<string, number>> = {
	trace: 10,
	debug: 20,
	info: 30,
	warn: 40,
	error: 50,
	fatal: 60,
};

const LEVEL_LABELS: Readonly<Record<number, string>> = {
	10: "TRACE",
	20: "DEBUG",
	30: "INFO",
	40: "WARN",
	50: "ERROR",
	60: "FATAL",
};

const RESERVED_LOG_KEYS: ReadonlySet<string> = new Set([
	"level",
	"time",
	"msg",
	"pid",
	"hostname",
	"err",
	"error",
]);

const DURATION_MULTIPLIERS_MS: Readonly<Record<string, number>> = {
	s: 1_000,
	m: 60_000,
	h: 3_600_000,
	d: 86_400_000,
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses relative duration tokens like `30s`, `5m`, `2h`, or `3d` into milliseconds. */
export function parseDurationMs(str: string): number | null {
	if (!str || typeof str !== "string") {
		return null;
	}
	const match = str.trim().match(/^(\d+)([smhd])$/);
	if (!match) {
		return null;
	}
	const value = Number.parseInt(match[1], 10);
	const multiplier = DURATION_MULTIPLIERS_MS[match[2]];
	if (multiplier === undefined) {
		return null;
	}
	return value * multiplier;
}

/** Parses a relative duration (`5m`) or ISO-8601 timestamp into epoch milliseconds. */
export function parseSinceOption(sinceStr: string, nowMs = Date.now()): number | null {
	if (!sinceStr || typeof sinceStr !== "string") {
		return null;
	}
	const durationMs = parseDurationMs(sinceStr);
	if (durationMs !== null) {
		return nowMs - durationMs;
	}
	const parsedDate = Date.parse(sinceStr);
	return Number.isNaN(parsedDate) ? null : parsedDate;
}

/** Parses a single NDJSON log line, returning `null` for blank, malformed, or non-object lines. */
export function parseLogLine(line: string): Record<string, unknown> | null {
	if (!line || typeof line !== "string") {
		return null;
	}
	const trimmed = line.trim();
	if (trimmed === "") {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function compileLogFilter(options: LogFilterOptions): CompiledLogFilter {
	let minLevelWeight = 0;
	if (options.level !== undefined) {
		const normalizedLevel = options.level.trim().toLowerCase();
		const weight = LEVEL_WEIGHTS[normalizedLevel];
		if (weight === undefined) {
			const validLevels = Object.keys(LEVEL_WEIGHTS).join(", ");
			throw new Error(`Invalid log level "${options.level}". Expected one of: ${validLevels}.`);
		}
		minLevelWeight = weight;
	}

	let grepRegex: RegExp | null = null;
	if (options.grep !== undefined) {
		try {
			grepRegex = new RegExp(options.grep, "i");
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			throw new Error(`Invalid grep pattern "${options.grep}": ${detail}`);
		}
	}

	return {
		minLevelWeight,
		sinceTimeMs: options.sinceTimeMs,
		errorsOnly: options.errorsOnly ?? false,
		grepRegex,
	};
}

function matchesLogFilter(entry: Record<string, unknown>, filter: CompiledLogFilter): boolean {
	const entryLevel = typeof entry.level === "number" ? entry.level : 0;
	if (filter.minLevelWeight > 0 && entryLevel < filter.minLevelWeight) {
		return false;
	}
	if (
		filter.sinceTimeMs !== undefined &&
		typeof entry.time === "number" &&
		entry.time < filter.sinceTimeMs
	) {
		return false;
	}
	if (
		filter.errorsOnly &&
		entry.err === undefined &&
		entry.error === undefined &&
		entryLevel < ERROR_LEVEL_THRESHOLD
	) {
		return false;
	}
	if (filter.grepRegex !== null) {
		const text = `${String(entry.msg ?? "")} ${JSON.stringify(entry)}`;
		if (!filter.grepRegex.test(text)) {
			return false;
		}
	}
	return true;
}

function applyCompiledFilter(
	entries: Record<string, unknown>[],
	compiled: CompiledLogFilter,
	tail?: number,
): Record<string, unknown>[] {
	const filtered = entries.filter((entry) => matchesLogFilter(entry, compiled));
	if (tail !== undefined && tail > 0 && filtered.length > tail) {
		return filtered.slice(filtered.length - tail);
	}
	return filtered;
}

/** Filters parsed log entries by level, timestamp, error presence, grep pattern, and tail limit. */
export function filterLogEntries(
	entries: Record<string, unknown>[],
	options: LogFilterOptions,
): Record<string, unknown>[] {
	return applyCompiledFilter(entries, compileLogFilter(options), options.tail);
}

/** Formats a parsed Pino log entry into a human-readable line with optional error stack details. */
export function formatLogEntry(entry: Record<string, unknown>): string {
	const time = typeof entry.time === "number" ? new Date(entry.time).toISOString() : "UNKNOWN_TIME";
	const levelNum = typeof entry.level === "number" ? entry.level : DEFAULT_LEVEL_NUM;
	const levelStr = LEVEL_LABELS[levelNum] ?? "INFO";
	const msg = String(entry.msg ?? "");

	const contextObj: Record<string, unknown> = {};
	for (const [key, val] of Object.entries(entry)) {
		if (!RESERVED_LOG_KEYS.has(key)) {
			contextObj[key] = val;
		}
	}

	const contextStr = Object.keys(contextObj).length > 0 ? ` ${JSON.stringify(contextObj)}` : "";
	let out = `[${time}] [${levelStr}] ${msg}${contextStr}`;

	const rawErr = entry.err ?? entry.error;
	if (isRecord(rawErr)) {
		if (rawErr.type !== undefined) {
			out += `\n  Type: ${String(rawErr.type)}`;
		}
		if (rawErr.message !== undefined) {
			out += `\n  Error: ${String(rawErr.message)}`;
		}
		if (rawErr.stack !== undefined) {
			const stackLines = String(rawErr.stack).split("\n").slice(1).join("\n");
			out += `\n  Stack:\n${stackLines}`;
		}
	}
	return out;
}

/** Parses CLI flags using `node:util` `parseArgs` with strict validation. */
export function parseCliArgs(args: string[]): InspectLogsOptions {
	const { values } = parseArgs({
		args,
		strict: true,
		allowPositionals: false,
		options: {
			file: { type: "string", short: "f" },
			dir: { type: "string", short: "d" },
			tail: { type: "string", short: "n" },
			level: { type: "string", short: "l" },
			since: { type: "string", short: "s" },
			grep: { type: "string", short: "g" },
			"errors-only": { type: "boolean", short: "e" },
			follow: { type: "boolean", short: "w" },
			raw: { type: "boolean", short: "r" },
			list: { type: "boolean" },
		},
	});

	let tail = DEFAULT_TAIL_LIMIT;
	if (values.tail !== undefined) {
		if (!/^\d+$/.test(values.tail.trim())) {
			throw new Error(`Invalid --tail value "${values.tail}". Expected a non-negative integer.`);
		}
		tail = Number.parseInt(values.tail.trim(), 10);
	}

	return {
		tail,
		...(values.file !== undefined ? { file: values.file } : {}),
		...(values.dir !== undefined ? { dir: values.dir } : {}),
		...(values.level !== undefined ? { level: values.level } : {}),
		...(values.since !== undefined ? { since: values.since } : {}),
		...(values.grep !== undefined ? { grep: values.grep } : {}),
		...(values["errors-only"] ? { errorsOnly: true } : {}),
		...(values.follow ? { follow: true } : {}),
		...(values.raw ? { raw: true } : {}),
		...(values.list ? { list: true } : {}),
	};
}

function listLogFiles(logDir: string): void {
	const files = fs.existsSync(logDir)
		? fs
				.readdirSync(logDir, { withFileTypes: true })
				.filter(
					(entry) => entry.isFile() && entry.name.startsWith("app-") && entry.name.endsWith(".log"),
				)
				.map((entry) => entry.name)
				.sort((a, b) => b.localeCompare(a))
		: [];

	console.log(`Available log files in ${logDir}/ (${files.length}):`);
	for (const file of files) {
		console.log(`  - ${path.join(logDir, file)}`);
	}
}

function parseLogEntriesFromFile(filePath: string): Record<string, unknown>[] {
	const lines = fs.readFileSync(filePath, "utf-8").split("\n");
	let malformedCount = 0;
	const entries: Record<string, unknown>[] = [];
	for (const line of lines) {
		if (line.trim() === "") {
			continue;
		}
		const parsed = parseLogLine(line);
		if (parsed) {
			entries.push(parsed);
		} else {
			malformedCount += 1;
		}
	}
	if (malformedCount > 0) {
		console.warn(`[WARN] Skipped ${malformedCount} malformed log line(s).`);
	}
	return entries;
}

/** Executes the log inspection CLI workflow for listing, filtering, or following session logs. */
export async function runInspectLogs(options: InspectLogsOptions): Promise<void> {
	const logDir = options.dir ?? process.env.LOG_DIR ?? "logs";
	if (options.list) {
		listLogFiles(logDir);
		return;
	}

	const manager = new LogFileManager(logDir);
	const targetFile = options.file ?? manager.resolveLatestLogFile();
	if (!targetFile || !fs.existsSync(targetFile)) {
		console.log("No log entries found matching criteria. (Log file not found)");
		return;
	}

	let sinceTimeMs = options.sinceTimeMs;
	if (options.since !== undefined) {
		const parsedSinceMs = parseSinceOption(options.since);
		if (parsedSinceMs === null) {
			throw new Error(
				`Invalid --since value "${options.since}". Use a duration (e.g. 15m, 2h) or ISO-8601 timestamp.`,
			);
		}
		sinceTimeMs = parsedSinceMs;
	}

	const filterOptions: LogFilterOptions = {
		level: options.level,
		sinceTimeMs,
		grep: options.grep,
		errorsOnly: options.errorsOnly,
		tail: options.tail,
	};
	const compiledFilter = compileLogFilter(filterOptions);

	const entries = parseLogEntriesFromFile(targetFile);
	const matched = applyCompiledFilter(entries, compiledFilter, options.tail);

	if (matched.length === 0 && !options.follow) {
		console.log("No log entries found matching criteria.");
		return;
	}

	for (const entry of matched) {
		console.log(options.raw ? JSON.stringify(entry) : formatLogEntry(entry));
	}

	if (options.follow) {
		await startFollow(targetFile, compiledFilter, options.raw ?? false);
	}
}

async function startFollow(
	filePath: string,
	filter: CompiledLogFilter,
	raw: boolean,
): Promise<void> {
	let currentSize = fs.statSync(filePath).size;
	let isReading = false;
	console.log(`\n--- Following ${filePath} (Press Ctrl+C to stop) ---`);

	await new Promise<void>((resolve) => {
		const pollTimer = setInterval(() => {
			if (isReading) {
				return;
			}
			try {
				const stats = fs.statSync(filePath);
				if (stats.size < currentSize) {
					currentSize = 0;
				}
				if (stats.size === currentSize) {
					return;
				}

				const start = currentSize;
				// Node's `end` byte offset is inclusive, so read up to `stats.size - 1`.
				const end = stats.size - 1;
				currentSize = stats.size;
				isReading = true;

				const stream = fs.createReadStream(filePath, { start, end });
				const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

				let finished = false;
				const finishRead = (): void => {
					if (!finished) {
						finished = true;
						isReading = false;
					}
				};

				rl.on("line", (line) => {
					const entry = parseLogLine(line);
					if (!entry || !matchesLogFilter(entry, filter)) {
						return;
					}
					console.log(raw ? JSON.stringify(entry) : formatLogEntry(entry));
				});
				rl.once("close", finishRead);
				stream.once("error", () => {
					rl.close();
					finishRead();
				});
			} catch {
				isReading = false;
			}
		}, FOLLOW_POLL_INTERVAL_MS);

		const stopFollowing = (): void => {
			clearInterval(pollTimer);
			process.off("SIGINT", stopFollowing);
			process.off("SIGTERM", stopFollowing);
			resolve();
		};

		process.on("SIGINT", stopFollowing);
		process.on("SIGTERM", stopFollowing);
	});
}

if (require.main === module) {
	try {
		const options = parseCliArgs(process.argv.slice(2));
		void runInspectLogs(options).catch((err) => {
			console.error("Error inspecting logs:", err instanceof Error ? err.message : err);
			process.exit(1);
		});
	} catch (err) {
		console.error("Error inspecting logs:", err instanceof Error ? err.message : err);
		process.exit(1);
	}
}
