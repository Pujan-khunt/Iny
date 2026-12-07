import {
	LLMError,
	type LLMErrorOptions,
	LLMAuthenticationError,
	LLMInsufficientBalanceError,
	LLMRateLimitError,
	LLMServerOverloadedError,
} from "../../../core/errors/LLMErrors";

function buildErrorForStatus(
	status: number | undefined,
	message: string,
	opts: LLMErrorOptions,
): LLMError {
	switch (status) {
		case 401:
			return new LLMAuthenticationError(message, opts);
		case 402:
			return new LLMInsufficientBalanceError(message, opts);
		case 429:
			return new LLMRateLimitError(message, opts);
		case 503:
			return new LLMServerOverloadedError(message, opts);
		default:
			return new LLMError(message, opts);
	}
}

interface ErrorWithHttpMetadata {
	status?: number;
	code?: string;
	message?: string;
}

/**
 * Translates low-level provider or network errors into domain-specific LLM error subclasses.
 * Always throws and never returns.
 *
 * @param error The raw error encountered during API communication.
 * @throws LLMError or a specific subclass corresponding to the HTTP status.
 */
export function translateAndThrowDeepseekError(error: unknown): never {
	if (error instanceof LLMError) {
		throw error;
	}

	const errObj =
		typeof error === "object" && error !== null ? (error as ErrorWithHttpMetadata) : undefined;
	const status = errObj?.status;
	const code = errObj?.code;
	const message = errObj?.message || "Error occurred while communicating with LLM provider";
	const opts: LLMErrorOptions = { status, code, cause: error };

	throw buildErrorForStatus(status, message, opts);
}
