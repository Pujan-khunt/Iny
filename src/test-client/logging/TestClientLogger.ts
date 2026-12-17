/**
 * File-only synchronous Pino logger factory for the WhatsApp test-client subsystem.
 * Routes all log output strictly to disk so MCP JSON-RPC framing over stdout is never corrupted.
 */

import pino, { type Logger } from "pino";
import type { TestClientLogLevel } from "../config/TestClientConfig";

/** Creates a synchronous file-backed Pino logger, creating missing parent directories automatically. */
export function createTestClientLogger(
	logFilePath: string,
	level: TestClientLogLevel = "info",
): Logger {
	// `sync: true` guarantees entries flush to disk before abrupt MCP host teardown or process exit.
	const destination = pino.destination({
		dest: logFilePath,
		sync: true,
		mkdir: true,
	});

	return pino(
		{
			level,
			timestamp: pino.stdTimeFunctions.isoTime,
		},
		destination,
	);
}
