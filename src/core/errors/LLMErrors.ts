/**
 * Provider-agnostic domain error hierarchy for LLM communication failures.
 * Outbound LLM adapters translate SDK, HTTP, and response errors into these classes
 * so core use cases can classify and handle provider failures without SDK coupling.
 */

export interface LLMErrorOptions {
	readonly status?: number;
	readonly code?: string;
	readonly cause?: unknown;
}

export class LLMError extends Error {
	readonly status?: number;
	readonly code?: string;

	constructor(message: string, options?: LLMErrorOptions) {
		let errorOptions: ErrorOptions | undefined;
		if (options?.cause !== undefined) {
			errorOptions = { cause: options.cause };
		}
		super(message, errorOptions);
		this.name = this.constructor.name;
		this.status = options?.status;
		this.code = options?.code;
	}
}

export class LLMAuthenticationError extends LLMError {}
export class LLMInsufficientBalanceError extends LLMError {}
export class LLMRateLimitError extends LLMError {}
export class LLMServerOverloadedError extends LLMError {}
