/**
 * Outbound request builder and inbound response parser for JsonLLMPort.
 * Serializes structured inputs and magic-byte-detected images for DeepSeek `json_object`
 * mode, and extracts parsed JSON, chain-of-thought reasoning, and token usage.
 */

import type OpenAI from "openai";
import { LLMError } from "../../../core/errors/LLMErrors";
import type { JsonLLMResponse, LLMTokenUsage } from "../../../core/ports/JsonLLMPort";
import { extractReasoning } from "./DeepseekResponseParser";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JSON_KEYWORD_REGEX = /\bjson\b/i;
// Keep the fallback plain prose; referencing wire syntax like `json_object` confuses model reasoning.
const JSON_FORMAT_FALLBACK = "\n\nRespond with a valid JSON object.";

function ensureJsonKeyword(systemPrompt: string): string {
	if (JSON_KEYWORD_REGEX.test(systemPrompt)) {
		return systemPrompt;
	}
	return `${systemPrompt}${JSON_FORMAT_FALLBACK}`;
}

/** Extracts cached, uncached, completion, and reasoning token counts from OpenAI usage metadata. */
export function extractUsage(usage: OpenAI.CompletionUsage | undefined): LLMTokenUsage {
	if (!usage) {
		return {
			cachedPromptTokens: 0,
			uncachedPromptTokens: 0,
			completionTokens: 0,
			reasoningTokens: 0,
		};
	}
	const promptTokens = usage.prompt_tokens ?? 0;
	const cachedPromptTokens = usage.prompt_tokens_details?.cached_tokens ?? 0;
	const completionTokens = usage.completion_tokens ?? 0;
	const reasoningTokens = usage.completion_tokens_details?.reasoning_tokens ?? 0;
	return {
		cachedPromptTokens,
		uncachedPromptTokens: Math.max(0, promptTokens - cachedPromptTokens),
		completionTokens,
		reasoningTokens,
	};
}

/** Parses non-blank JSON text, returning `undefined` on empty or malformed payloads. */
export function parseJsonContent(content: string | null | undefined): unknown {
	if (!content || content.trim() === "") {
		return undefined;
	}
	try {
		return JSON.parse(content);
	} catch {
		return undefined;
	}
}

/** Inspects magic bytes to detect PNG, JPEG, WebP, or GIF MIME types, defaulting to `image/png`. */
export function detectImageMimeType(img: Buffer): string {
	if (img.length >= 3 && img[0] === 0xff && img[1] === 0xd8 && img[2] === 0xff) {
		return "image/jpeg";
	}
	if (
		img.length >= PNG_SIGNATURE.length &&
		img.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
	) {
		return "image/png";
	}
	if (
		img.length >= 12 &&
		img.subarray(0, 4).toString("ascii") === "RIFF" &&
		img.subarray(8, 12).toString("ascii") === "WEBP"
	) {
		return "image/webp";
	}
	if (img.length >= 6) {
		const gifHeader = img.subarray(0, 6).toString("ascii");
		if (gifHeader === "GIF87a" || gifHeader === "GIF89a") {
			return "image/gif";
		}
	}
	return "image/png";
}

/** Builds OpenAI system and user messages (with optional base64 images) for JSON mode. */
export function buildJsonMessages(
	systemPrompt: string,
	input: Readonly<Record<string, unknown>>,
	images?: readonly Buffer[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
	const serializedInput = JSON.stringify(input, null, 2);
	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{ role: "system", content: ensureJsonKeyword(systemPrompt) },
	];
	if (!images || images.length === 0) {
		messages.push({ role: "user", content: serializedInput });
		return messages;
	}

	const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
		{ type: "text", text: serializedInput },
	];
	for (const img of images) {
		const mimeType = detectImageMimeType(img);
		parts.push({
			type: "image_url",
			image_url: { url: `data:${mimeType};base64,${img.toString("base64")}` },
		});
	}
	messages.push({ role: "user", content: parts });
	return messages;
}

/** Parses an OpenAI ChatCompletion JSON-mode response into a domain `JsonLLMResponse`. */
export function parseJsonResponse(res: OpenAI.Chat.Completions.ChatCompletion): JsonLLMResponse {
	const choice = res.choices?.[0];
	if (!choice || !choice.message) {
		throw new LLMError("No message returned from LLM provider");
	}

	const rawContent = choice.message.content ?? "";
	const reasoning = extractReasoning(choice.message);

	return {
		rawContent,
		data: parseJsonContent(rawContent),
		...(reasoning !== undefined ? { reasoning } : {}),
		usage: extractUsage(res.usage),
		finishReason: choice.finish_reason ?? "stop",
		model: res.model,
	};
}
