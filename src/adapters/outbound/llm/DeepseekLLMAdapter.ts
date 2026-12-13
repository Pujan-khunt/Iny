/**
 * Outbound LLM adapter implementing ChatLLMPort and JsonLLMPort over the DeepSeek API.
 * Owns the OpenAI SDK client, defaults, logging, and error-translation boundary while
 * delegating wire serialization and parsing to pure helper modules.
 */

import OpenAI from "openai";
import type {
	ChatCompletionParams,
	ChatLLMPort,
	ChatLLMResponse,
} from "../../../core/ports/ChatLLMPort";
import type {
	JsonCompletionParams,
	JsonLLMPort,
	JsonLLMResponse,
} from "../../../core/ports/JsonLLMPort";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import { translateAndThrowDeepseekError } from "./DeepseekErrorTranslator";
import { buildJsonMessages, parseJsonResponse } from "./DeepseekJsonMapper";
import { mapDomainMessagesToOpenAI, mapToolDefinitionsToOpenAI } from "./DeepseekRequestMapper";
import { parseOpenAIResponse } from "./DeepseekResponseParser";

const DEFAULT_BASE_URL = "https://api.deepseek.com";
const DEFAULT_MODEL = "deepseek-flash";

/** Optional configuration overrides for `DeepseekLLMAdapter`. */
export interface DeepseekLLMAdapterOptions {
	readonly baseURL?: string;
	readonly model?: string;
}

export class DeepseekLLMAdapter implements ChatLLMPort, JsonLLMPort {
	private readonly client: OpenAI;
	private readonly model: string;

	constructor(
		apiKey: string,
		private readonly logger: LoggerPort,
		options?: DeepseekLLMAdapterOptions,
	) {
		const baseURL = options?.baseURL ?? DEFAULT_BASE_URL;
		this.model = options?.model ?? DEFAULT_MODEL;

		this.client = new OpenAI({
			apiKey,
			baseURL,
		});
	}

	async completeChat(params: ChatCompletionParams): Promise<ChatLLMResponse> {
		const openAIMessages = mapDomainMessagesToOpenAI(params.systemPrompt, params.messages);
		const openAITools = mapToolDefinitionsToOpenAI(params.tools);

		this.logger.debug("Sending request to Deepseek LLM", {
			model: this.model,
			messageCount: openAIMessages.length,
		});

		try {
			const response = await this.client.chat.completions.create({
				model: this.model,
				messages: openAIMessages,
				tools: openAITools,
				tool_choice: openAITools ? "auto" : undefined,
				n: 1,
			});
			return parseOpenAIResponse(response, this.logger);
		} catch (error) {
			translateAndThrowDeepseekError(error);
		}
	}

	async completeJson(params: JsonCompletionParams): Promise<JsonLLMResponse> {
		const messages = buildJsonMessages(params.systemPrompt, params.input, params.images);

		this.logger.debug("Sending JSON request to Deepseek LLM", {
			model: this.model,
			messageCount: messages.length,
			imageCount: params.images?.length ?? 0,
		});

		try {
			const res = await this.client.chat.completions.create(
				{
					model: this.model,
					messages,
					response_format: { type: "json_object" },
					temperature: 0,
				},
				{ signal: params.signal },
			);
			return parseJsonResponse(res);
		} catch (error) {
			translateAndThrowDeepseekError(error);
		}
	}
}
