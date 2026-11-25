import fs from "fs";
import path from "path";
import pino, { Logger } from "pino";

/**
 * Creates and configures a dedicated Pino file logger for the test client subsystem.
 *
 * All logs are written strictly to the specified file path to prevent
 * contamination of standard output (stdio) used by MCP JSON-RPC transports.
 *
 * @param logFilePath Absolute path to destination log file.
 * @param level Logging threshold level (defaults to "info").
 * @returns Configured synchronous Pino logger instance.
 */
export function createTestClientLogger(logFilePath: string, level: string = "info"): Logger {
	const dir = path.dirname(logFilePath);
	if (!fs.existsSync(dir)) {
		fs.mkdirSync(dir, { recursive: true });
	}

	const destination = pino.destination({
		dest: logFilePath,
		sync: true,
	});

	return pino(
		{
			level,
			timestamp: pino.stdTimeFunctions.isoTime,
		},
		destination,
	);
}
