export interface LLMTokenUsage {
	readonly cachedPromptTokens: number;
	readonly uncachedPromptTokens: number;
	readonly completionTokens: number;
	readonly reasoningTokens: number;
}

export interface JsonLLMResponse {
	readonly rawContent: string;
	readonly data?: unknown;
	readonly reasoning?: string;
	readonly usage: LLMTokenUsage;
	readonly finishReason: string;
	readonly model: string;
}

export interface JsonCompletionParams {
	readonly systemPrompt: string;
	readonly input: Readonly<Record<string, unknown>>;
	readonly images?: readonly Buffer[];
	readonly signal?: AbortSignal;
}

/**
 * Outbound port for structured JSON completions (such as ingestion pipeline passes).
 * Accepts structured input and serializes it at the adapter boundary.
 */
export interface JsonLLMPort {
	completeJson(params: JsonCompletionParams): Promise<JsonLLMResponse>;
}
