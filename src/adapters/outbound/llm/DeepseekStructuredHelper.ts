import type OpenAI from "openai";
import type { StructuredLLMResponse } from "../../../core/ports/LLMPort";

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

export function parseJsonContent<T>(content: string | null | undefined): T | undefined {
	if (!content) return undefined;
	try {
		return JSON.parse(content) as T;
	} catch {
		return undefined;
	}
}

export function buildStructuredMessages(
	systemPrompt: string,
	prompt: string,
	images?: Buffer[],
): OpenAI.Chat.Completions.ChatCompletionMessageParam[] {
	const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
		{ role: "system", content: systemPrompt },
	];
	if (!images || images.length === 0) {
		messages.push({ role: "user", content: prompt });
		return messages;
	}
	const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [
		{ type: "text", text: prompt },
	];
	for (const img of images) {
		parts.push({
			type: "image_url",
			image_url: { url: `data:image/png;base64,${img.toString("base64")}` },
		});
	}
	messages.push({ role: "user", content: parts });
	return messages;
}

export function parseStructuredChoice<T>(
	res: OpenAI.Chat.Completions.ChatCompletion,
): StructuredLLMResponse<T> {
	const choice = res.choices[0];
	const rawContent = choice?.message?.content ?? "";
	return {
		rawContent,
		data: parseJsonContent<T>(rawContent),
		usage: extractUsage(res.usage),
		finishReason: choice?.finish_reason ?? "stop",
		model: res.model,
	};
}
