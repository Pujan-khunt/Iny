import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createTestClientLogger } from "../../../src/test-client/logging/TestClientLogger";

describe("TestClientLogger", () => {
	it("creates parent directory and writes log records to specified file", () => {
		const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "iny-log-test-"));
		const logFile = path.join(tempDir, "logs", "test.log");

		const logger = createTestClientLogger(logFile, "info");
		logger.info("test log entry");

		expect(fs.existsSync(logFile)).toBe(true);
		const content = fs.readFileSync(logFile, "utf-8");
		expect(content).toContain("test log entry");

		fs.rmSync(tempDir, { recursive: true, force: true });
	});
});
