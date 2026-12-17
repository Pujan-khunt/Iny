/**
 * Manages per-run session log files (`app-<timestamp>.log`), `latest.log` pointers,
 * age-based retention pruning, and newest-log resolution for runtime boot and `scripts/inspect-logs.ts`.
 */

import fs from "node:fs";
import path from "node:path";

export interface LogFileSession {
	readonly logFilePath: string;
	readonly latestSymlinkPath: string;
}

export class LogFileManager {
	constructor(
		private readonly logDir: string = "logs",
		private readonly retentionDays: number = 7,
	) {}

	/** Creates a unique session log file in `logDir` and updates the `latest.log` pointer. */
	initializeSession(now: Date = new Date()): LogFileSession {
		fs.mkdirSync(this.logDir, { recursive: true });
		const timestamp = now.toISOString().replace(/:/g, "-").split(".")[0];
		const logFilePath = this.generateUniqueSessionPath(timestamp);

		// Touch immediately so same-second boots detect collisions and latest.log points to an existing file.
		fs.closeSync(fs.openSync(logFilePath, "w"));

		const latestSymlinkPath = path.join(this.logDir, "latest.log");
		this.updateLatestPointer(logFilePath, latestSymlinkPath);

		return { logFilePath, latestSymlinkPath };
	}

	private generateUniqueSessionPath(timestamp: string): string {
		const base = path.join(this.logDir, `app-${timestamp}.log`);
		if (!fs.existsSync(base)) return base;

		let counter = 1;
		let candidate = path.join(this.logDir, `app-${timestamp}-${counter}.log`);
		while (fs.existsSync(candidate)) {
			counter++;
			candidate = path.join(this.logDir, `app-${timestamp}-${counter}.log`);
		}
		return candidate;
	}

	/** Deletes session log files older than `retentionDays` and returns their paths. */
	pruneOldLogs(now: Date = new Date()): string[] {
		if (!fs.existsSync(this.logDir)) return [];
		const maxAgeMs = this.retentionDays * 86_400_000;
		const pruned: string[] = [];
		const entries = fs.readdirSync(this.logDir, { withFileTypes: true });

		for (const entry of entries) {
			if (!this.isSessionLogFile(entry)) continue;
			const fullPath = path.join(this.logDir, entry.name);
			if (this.tryPruneFile(fullPath, now, maxAgeMs)) {
				pruned.push(fullPath);
			}
		}
		return pruned;
	}

	/** Resolves the active log file via `latest.log` or falls back to the newest session log by mtime. */
	resolveLatestLogFile(): string | null {
		if (!fs.existsSync(this.logDir)) return null;
		const latestPath = path.join(this.logDir, "latest.log");
		const resolvedLatest = this.resolveSymlinkOrPointer(latestPath);
		if (resolvedLatest !== null) return resolvedLatest;

		return this.discoverNewestLogFile();
	}

	private isSessionLogFile(entry: fs.Dirent): boolean {
		return entry.isFile() && entry.name.startsWith("app-") && entry.name.endsWith(".log");
	}

	private tryPruneFile(filePath: string, now: Date, maxAgeMs: number): boolean {
		try {
			const stats = fs.statSync(filePath);
			if (now.getTime() - stats.mtimeMs > maxAgeMs) {
				fs.unlinkSync(filePath);
				return true;
			}
		} catch {
			// Gracefully ignore filesystem deletion errors
		}
		return false;
	}

	private resolveSymlinkOrPointer(latestPath: string): string | null {
		try {
			if (fs.lstatSync(latestPath).isSymbolicLink()) {
				return fs.realpathSync(latestPath);
			}
			const content = fs.readFileSync(latestPath, "utf-8").trim();
			return content !== "" && fs.existsSync(content) ? content : null;
		} catch {
			// Missing pointer or broken symlink triggers newest-file discovery fallback.
			return null;
		}
	}

	private discoverNewestLogFile(): string | null {
		const files = fs
			.readdirSync(this.logDir, { withFileTypes: true })
			.filter((entry) => this.isSessionLogFile(entry))
			.map((entry) => path.join(this.logDir, entry.name));

		if (files.length === 0) return null;
		files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
		return files[0];
	}

	private updateLatestPointer(target: string, link: string): void {
		try {
			fs.rmSync(link, { force: true });
		} catch {
			// Ignore existing pointer removal failure
		}

		try {
			fs.symlinkSync(path.resolve(target), link);
		} catch {
			try {
				fs.writeFileSync(link, target, "utf-8");
			} catch {
				// Ignore fallback pointer file write failure
			}
		}
	}
}
