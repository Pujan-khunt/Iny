import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { LogFileManager } from "../../../../src/adapters/outbound/logger/LogFileManager";

describe("LogFileManager", () => {
	let testDir: string;

	beforeEach(() => {
		testDir = fs.mkdtempSync(path.join(os.tmpdir(), "log-file-manager-test-"));
	});

	afterEach(() => {
		if (fs.existsSync(testDir)) {
			fs.rmSync(testDir, { recursive: true, force: true });
		}
	});

	it("creates log directory, initializes session file, and updates latest pointer", () => {
		const nestedDir = path.join(testDir, "nested-logs");
		const manager = new LogFileManager(nestedDir, 7);
		const date = new Date("2026-11-05T12:30:45Z");

		const session = manager.initializeSession(date);
		expect(fs.existsSync(session.logFilePath)).toBe(true);
		expect(path.basename(session.logFilePath)).toBe("app-2026-11-05T12-30-45.log");

		expect(fs.realpathSync(session.latestSymlinkPath)).toBe(fs.realpathSync(session.logFilePath));
	});

	it("replaces an existing or dangling latest.log symlink on initializeSession", () => {
		const manager = new LogFileManager(testDir, 7);
		fs.symlinkSync(path.join(testDir, "missing-target.log"), path.join(testDir, "latest.log"));

		const session = manager.initializeSession(new Date("2026-11-05T12:30:45Z"));
		expect(fs.realpathSync(session.latestSymlinkPath)).toBe(fs.realpathSync(session.logFilePath));
	});

	it("creates unique session log files when multiple boots occur within the same second", () => {
		const manager = new LogFileManager(testDir, 7);
		const date = new Date("2026-11-05T12:30:45Z");

		const session1 = manager.initializeSession(date);
		const session2 = manager.initializeSession(date);
		const session3 = manager.initializeSession(date);

		expect(path.basename(session1.logFilePath)).toBe("app-2026-11-05T12-30-45.log");
		expect(path.basename(session2.logFilePath)).toBe("app-2026-11-05T12-30-45-1.log");
		expect(path.basename(session3.logFilePath)).toBe("app-2026-11-05T12-30-45-2.log");
		expect(fs.existsSync(session1.logFilePath)).toBe(true);
		expect(fs.existsSync(session2.logFilePath)).toBe(true);
		expect(fs.existsSync(session3.logFilePath)).toBe(true);
	});

	it("prunes session logs older than retention days while ignoring recent and non-session entries", () => {
		const manager = new LogFileManager(testDir, 7);
		const now = new Date("2026-11-15T12:00:00Z");

		const oldFile = path.join(testDir, "app-2026-11-01T12-00-00.log");
		const recentFile = path.join(testDir, "app-2026-11-12T12-00-00.log");
		const nonSessionFile = path.join(testDir, "notes.txt");
		const appNamedDir = path.join(testDir, "app-dir.log");

		fs.writeFileSync(oldFile, "old log");
		fs.writeFileSync(recentFile, "recent log");
		fs.writeFileSync(nonSessionFile, "keep me");
		fs.mkdirSync(appNamedDir);

		const oldMtime = new Date("2026-11-01T12:00:00Z");
		const recentMtime = new Date("2026-11-12T12:00:00Z");
		fs.utimesSync(oldFile, oldMtime, oldMtime);
		fs.utimesSync(recentFile, recentMtime, recentMtime);
		fs.utimesSync(nonSessionFile, oldMtime, oldMtime);
		fs.utimesSync(appNamedDir, oldMtime, oldMtime);

		const pruned = manager.pruneOldLogs(now);
		expect(pruned).toEqual([oldFile]);
		expect(fs.existsSync(oldFile)).toBe(false);
		expect(fs.existsSync(recentFile)).toBe(true);
		expect(fs.existsSync(nonSessionFile)).toBe(true);
		expect(fs.existsSync(appNamedDir)).toBe(true);
	});

	it("returns empty list when pruning a non-existent log directory", () => {
		const missingManager = new LogFileManager(path.join(testDir, "missing"), 7);
		expect(missingManager.pruneOldLogs()).toEqual([]);
	});
});
