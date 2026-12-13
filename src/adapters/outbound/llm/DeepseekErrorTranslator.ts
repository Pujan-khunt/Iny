/**
 * Translates OpenAI/DeepSeek SDK and HTTP transport errors into domain LLMError subclasses.
 * Used internally by DeepseekLLMAdapter so core callers never depend on SDK error shapes.
 */

import {
	LLMAuthenticationError,
	LLMError,
	type LLMErrorOptions,
	LLMInsufficientBalanceError,
	LLMRateLimitError,
	LLMServerOverloadedError,
} from "../../../core/errors/LLMErrors";

type LLMErrorConstructor = new (message: string, options?: LLMErrorOptions) => LLMError;

const DEFAULT_ERROR_MESSAGE = "Error occurred while communicating with LLM provider";

const STATUS_ERROR_MAP: ReadonlyMap<number, LLMErrorConstructor> = new Map<
	number,
	LLMErrorConstructor
>([
	[401, LLMAuthenticationError],
	[402, LLMInsufficientBalanceError],
	[429, LLMRateLimitError],
	[503, LLMServerOverloadedError],
]);

function extractErrorOptions(error: unknown): { message: string; options: LLMErrorOptions } {
	if (typeof error !== "object" || error === null) {
		return { message: DEFAULT_ERROR_MESSAGE, options: { cause: error } };
	}
	const raw = error as { status?: unknown; code?: unknown; message?: unknown };
	const status = typeof raw.status === "number" ? raw.status : undefined;
	// OpenAI APIError declares `code: string | null | undefined`; normalize null to undefined.
	const code = typeof raw.code === "string" ? raw.code : undefined;
	const message =
		typeof raw.message === "string" && raw.message.trim() !== ""
			? raw.message
			: DEFAULT_ERROR_MESSAGE;
	return { message, options: { status, code, cause: error } };
}

/** Translates a raw provider or network error into an `LLMError` subclass and throws it. */
export function translateAndThrowDeepseekError(error: unknown): never {
	if (error instanceof LLMError) {
		throw error;
	}

	const { message, options } = extractErrorOptions(error);
	const ErrorClass =
		options.status !== undefined ? (STATUS_ERROR_MAP.get(options.status) ?? LLMError) : LLMError;

	throw new ErrorClass(message, options);
}
