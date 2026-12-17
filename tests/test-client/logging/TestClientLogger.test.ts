import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, afterEach, vi } from "vitest";
import { createTestClientLogger } from "../../../src/test-client/logging/TestClientLogger";

describe("TestClientLogger", () => {
	let tempDir: string | null = null;

	afterEach(() => {
		vi.restoreAllMocks();
		if (tempDir !== null) {
			fs.rmSync(tempDir, { recursive: true, force: true });
			tempDir = null;
		}
	});

	it("creates nested parent directories and writes ISO-timestamped records without touching stdout", () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "iny-log-test-"));
		const logFile = path.join(tempDir, "nested", "logs", "test.log");
		const stdoutSpy = vi.spyOn(process.stdout, "write");

		const logger = createTestClientLogger(logFile, "info");
		logger.info("test log entry");

		expect(stdoutSpy).not.toHaveBeenCalled();
		expect(fs.existsSync(logFile)).toBe(true);

		const record = JSON.parse(fs.readFileSync(logFile, "utf-8").trim()) as {
			msg: string;
			time: string;
		};
		expect(record.msg).toBe("test log entry");
		expect(record.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
	});

	it("enforces the configured log level threshold", () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "iny-log-test-"));
		const logFile = path.join(tempDir, "level.log");

		const logger = createTestClientLogger(logFile, "warn");
		logger.info("suppressed info");
		logger.warn("emitted warning");

		const content = fs.readFileSync(logFile, "utf-8");
		expect(content).not.toContain("suppressed info");
		expect(content).toContain("emitted warning");
	});
});
