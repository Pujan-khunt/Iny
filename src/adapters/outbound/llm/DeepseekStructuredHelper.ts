import type OpenAI from "openai";
import type { JsonLLMResponse } from "../../../core/ports/JsonLLMPort";

export function extractUsage(u: OpenAI.Chat.Completions.ChatCompletion["usage"]) {
	if (!u) {
		return {
			cachedPromptTokens: 0,
			uncachedPromptTokens: 0,
			completionTokens: 0,
			reasoningTokens: 0,
		};
	}
	const usageRecord = u as unknown as Record<string, unknown>;
	const details = usageRecord.prompt_tokens_details as { cached_tokens?: number } | undefined;
	const cached = details?.cached_tokens ?? 0;
	const completionDetails = usageRecord.completion_tokens_details as
		{ reasoning_tokens?: number } | undefined;
	const reasoning = completionDetails?.reasoning_tokens ?? 0;
	return {
		cachedPromptTokens: cached,
		uncachedPromptTokens: u.prompt_tokens - cached,
		completionTokens: u.completion_tokens,
		reasoningTokens: reasoning,
	};
}

export function parseJsonContent(content: string | null | undefined): unknown {
	if (!content) return undefined;
	try {
		return JSON.parse(content);
	} catch {
		return undefined;
	}
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JSON_KEYWORD_REGEX = /\bjson\b/i;
const JSON_FORMAT_FALLBACK = "\n\nRespond with a valid JSON object.";

function ensureJsonKeyword(systemPrompt: string, prompt: string): string {
	if (JSON_KEYWORD_REGEX.test(systemPrompt) || JSON_KEYWORD_REGEX.test(prompt)) {
		return systemPrompt;
	}
	return `${systemPrompt}${JSON_FORMAT_FALLBACK}`;
}

/**
 * Inspects image buffer magic bytes to determine its MIME type for base64 data URLs.
 * Supports PNG, JPEG, WebP, and GIF signatures, falling back to `image/png`.
 */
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

export function buildStructuredMessages(
	systemPrompt: string,
	input: Readonly<Record<string, unknown>>,
	images?: readonly Buffer[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
	const serializedInput = JSON.stringify(input, null, 2);
	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{ role: "system", content: ensureJsonKeyword(systemPrompt, serializedInput) },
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

export function parseStructuredChoice(
	res: OpenAI.Chat.Completions.ChatCompletion,
): JsonLLMResponse {
	const choice = res.choices[0];
	const rawContent = choice?.message?.content ?? "";
	const msgRecord = choice?.message as unknown as Record<string, unknown> | undefined;
	const rawReasoning = msgRecord?.reasoning_content ?? msgRecord?.reasoning;
	const reasoning =
		typeof rawReasoning === "string" && rawReasoning.trim().length > 0 ? rawReasoning : undefined;
	return {
		rawContent,
		data: parseJsonContent(rawContent),
		...(reasoning !== undefined ? { reasoning } : {}),
		usage: extractUsage(res.usage),
		finishReason: choice?.finish_reason ?? "stop",
		model: res.model,
	};
}
