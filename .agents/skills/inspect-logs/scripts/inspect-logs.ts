/**
 * Standalone CLI viewer for Iny's Pino NDJSON session logs.
 */

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const DEFAULT_TAIL = 30;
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
const DURATION_MS: Readonly<Record<string, number>> = {
	second: 1_000,
	seconds: 1_000,
	minute: 60_000,
	minutes: 60_000,
	hour: 3_600_000,
	hours: 3_600_000,
	day: 86_400_000,
	days: 86_400_000,
};
const RESERVED_KEYS = new Set(["level", "time", "msg", "pid", "hostname", "err", "error"]);

function listLogFiles(logDir: string): string[] {
	if (!fs.existsSync(logDir)) {
		return [];
	}
	return fs
		.readdirSync(logDir, { withFileTypes: true })
		.filter((e) => e.isFile() && e.name.startsWith("app-") && e.name.endsWith(".log"))
		.map((e) => e.name)
		.sort((a, b) => b.localeCompare(a))
		.map((name) => path.join(logDir, name));
}

function resolveLogFile(logDir: string, explicitFile?: string): string | null {
	if (explicitFile) {
		return explicitFile;
	}
	const latestPath = path.join(logDir, "latest.log");
	if (fs.existsSync(latestPath)) {
		return latestPath;
	}
	return listLogFiles(logDir)[0] ?? null;
}

function parseSinceMs(raw: string): number {
	const match = /^(\d+)\s*(seconds?|minutes?|hours?|days?)$/i.exec(raw.trim());
	if (match) {
		return Date.now() - Number(match[1]) * DURATION_MS[match[2].toLowerCase()];
	}
	const parsed = Date.parse(raw);
	if (Number.isNaN(parsed)) {
		throw new Error(
			`Invalid --since "${raw}". Use e.g. 15minutes, 2hours, or an ISO-8601 timestamp.`,
		);
	}
	return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatEntry(entry: Record<string, unknown>): string {
	const time = typeof entry.time === "number" ? new Date(entry.time).toISOString() : "UNKNOWN_TIME";
	const level = LEVEL_LABELS[typeof entry.level === "number" ? entry.level : 30] ?? "INFO";
	const msg = String(entry.msg ?? "");

	const context: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(entry)) {
		if (!RESERVED_KEYS.has(k)) {
			context[k] = v;
		}
	}
	const contextStr = Object.keys(context).length > 0 ? ` ${JSON.stringify(context)}` : "";
	let out = `[${time}] [${level}] ${msg}${contextStr}`;

	const err = entry.err ?? entry.error;
	if (isPlainObject(err)) {
		if (err.type !== undefined) out += `\n  Type: ${String(err.type)}`;
		if (err.message !== undefined) out += `\n  Error: ${String(err.message)}`;
		if (err.stack !== undefined) {
			out += `\n  Stack:\n${String(err.stack).split("\n").slice(1).join("\n")}`;
		}
	}
	return out;
}

function main(): void {
	const { values } = parseArgs({
		strict: true,
		allowPositionals: false,
		options: {
			file: { type: "string" },
			dir: { type: "string" },
			tail: { type: "string" },
			level: { type: "string" },
			since: { type: "string" },
			grep: { type: "string" },
			"errors-only": { type: "boolean" },
			raw: { type: "boolean" },
			list: { type: "boolean" },
		},
	});

	const logDir = values.dir ?? process.env.LOG_DIR ?? "logs";
	if (values.list) {
		const files = listLogFiles(logDir);
		console.log(`Available log files in ${logDir}/ (${files.length}):`);
		for (const file of files) {
			console.log(`  - ${file}`);
		}
		return;
	}

	const targetFile = resolveLogFile(logDir, values.file);
	if (!targetFile || !fs.existsSync(targetFile)) {
		console.log("No log entries found matching criteria. (Log file not found)");
		return;
	}

	let tail = DEFAULT_TAIL;
	if (values.tail !== undefined) {
		if (!/^\d+$/.test(values.tail.trim())) {
			throw new Error(`Invalid --tail "${values.tail}". Expected a non-negative integer.`);
		}
		tail = Number.parseInt(values.tail.trim(), 10);
	}

	let minLevel = 0;
	if (values.level !== undefined) {
		const weight = LEVEL_WEIGHTS[values.level.trim().toLowerCase()];
		if (weight === undefined) {
			throw new Error(`Invalid --level "${values.level}".`);
		}
		minLevel = weight;
	}

	const sinceMs = values.since !== undefined ? parseSinceMs(values.since) : undefined;
	const grepRegex = values.grep !== undefined ? new RegExp(values.grep, "i") : null;
	const errorsOnly = values["errors-only"] ?? false;

	const matched: Array<{ raw: string; entry: Record<string, unknown> }> = [];
	let malformed = 0;
	for (const line of fs.readFileSync(targetFile, "utf-8").split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;

		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			malformed += 1;
			continue;
		}
		if (!isPlainObject(parsed)) {
			malformed += 1;
			continue;
		}

		const level = typeof parsed.level === "number" ? parsed.level : 0;
		if (minLevel > 0 && level < minLevel) continue;
		if (sinceMs !== undefined && typeof parsed.time === "number" && parsed.time < sinceMs) {
			continue;
		}
		if (errorsOnly && parsed.err === undefined && parsed.error === undefined && level < 50) {
			continue;
		}
		if (grepRegex && !grepRegex.test(trimmed)) continue;

		matched.push({ raw: trimmed, entry: parsed });
	}

	if (malformed > 0) {
		console.warn(`[WARN] Skipped ${malformed} malformed log line(s).`);
	}

	const output = tail > 0 ? matched.slice(-tail) : matched;
	if (output.length === 0) {
		console.log("No log entries found matching criteria.");
		return;
	}

	for (const item of output) {
		console.log(values.raw ? item.raw : formatEntry(item.entry));
	}
}

try {
	main();
} catch (err) {
	console.error("Error inspecting logs:", err instanceof Error ? err.message : err);
	process.exit(1);
}
