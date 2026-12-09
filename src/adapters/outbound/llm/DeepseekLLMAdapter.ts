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
import { LoggerPort } from "../../../core/ports/LoggerPort";
import { mapDomainMessagesToOpenAI } from "./DeepseekRequestMapper";
import { mapToolDefinitionsToOpenAI } from "./DeepseekToolMapper";
import { parseOpenAIResponse } from "./DeepseekResponseParser";
import { translateAndThrowDeepseekError } from "./DeepseekErrorTranslator";
import { buildStructuredMessages, parseStructuredChoice } from "./DeepseekStructuredHelper";

/**
 * Configuration options for the DeepSeek LLM adapter.
 */
export interface DeepseekLLMAdapterOptions {
	baseURL?: string;
	model?: string;
	logger?: LoggerPort;
}

/**
 * Lightweight outbound adapter coordinating communication with the DeepSeek API.
 * Delegates message mapping, response parsing, and error translation to pure modules.
 */
export class DeepseekLLMAdapter implements ChatLLMPort, JsonLLMPort {
	private readonly client: OpenAI;
	private readonly baseURL: string;
	private readonly model: string;
	private readonly logger?: LoggerPort;

	constructor(apiKey: string, options?: DeepseekLLMAdapterOptions) {
		this.logger = options?.logger;
		this.baseURL = options?.baseURL ?? "https://api.deepseek.com";
		this.model = options?.model ?? "deepseek-flash";

		this.client = new OpenAI({
			apiKey,
			baseURL: this.baseURL,
		});
	}

	async completeChat(params: ChatCompletionParams): Promise<ChatLLMResponse> {
		const openAIMessages = mapDomainMessagesToOpenAI(params.systemPrompt, params.messages);
		const openAITools = mapToolDefinitionsToOpenAI(params.tools);

		this.logger?.debug("Sending request to Deepseek LLM", {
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
		const messages = buildStructuredMessages(params.systemPrompt, params.input, params.images);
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
			return parseStructuredChoice(res);
		} catch (error) {
			translateAndThrowDeepseekError(error);
		}
	}
}
