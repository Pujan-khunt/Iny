/** Immutable key-value metadata attached to a log entry or bound to a child logger. */
export type LogContext = Readonly<Record<string, unknown>>;

/**
 * Outbound port for leveled structured logging and scoped child loggers.
 * Decouples core use cases, runtime lifecycle, and adapters from concrete logging libraries.
 */
export interface LoggerPort {
	debug(message: string, context?: LogContext): void;
	info(message: string, context?: LogContext): void;
	warn(message: string, context?: LogContext): void;
	error(message: string, context?: LogContext): void;
	fatal(message: string, context?: LogContext): void;

	/** Creates a child logger that attaches `bindings` to every subsequent log entry. */
	child(bindings: LogContext): LoggerPort;
}
