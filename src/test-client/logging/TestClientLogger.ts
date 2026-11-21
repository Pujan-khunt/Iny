import fs from "fs";
import path from "path";
import pino, { Logger } from "pino";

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
