import { describe, it, expect } from "vitest";
import type OpenAI from "openai";
import {
	buildStructuredMessages,
	detectImageMimeType,
	extractUsage,
	parseJsonContent,
	parseStructuredChoice,
} from "../../../../src/adapters/outbound/llm/DeepseekStructuredHelper";

const PNG_BUF = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
const JPEG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BUF = Buffer.concat([
	Buffer.from("RIFF", "ascii"),
	Buffer.from([0x24, 0x00, 0x00, 0x00]),
	Buffer.from("WEBP", "ascii"),
	Buffer.from([0x56, 0x50, 0x38, 0x20]),
]);
const GIF87_BUF = Buffer.from("GIF87a\x01\x00\x01\x00", "ascii");
const GIF89_BUF = Buffer.from("GIF89a\x01\x00\x01\x00", "ascii");

describe("DeepseekStructuredHelper", () => {
	describe("detectImageMimeType", () => {
		it("detects PNG, JPEG, WebP, and GIF magic bytes", () => {
			expect(detectImageMimeType(PNG_BUF)).toBe("image/png");
			expect(detectImageMimeType(JPEG_BUF)).toBe("image/jpeg");
			expect(detectImageMimeType(WEBP_BUF)).toBe("image/webp");
			expect(detectImageMimeType(GIF87_BUF)).toBe("image/gif");
			expect(detectImageMimeType(GIF89_BUF)).toBe("image/gif");
		});

		it("falls back to image/png for empty, truncated, or unknown buffers", () => {
			expect(detectImageMimeType(Buffer.alloc(0))).toBe("image/png");
			expect(detectImageMimeType(Buffer.from([0xff, 0xd8]))).toBe("image/png");
			expect(detectImageMimeType(PNG_BUF.subarray(0, 7))).toBe("image/png");
			expect(detectImageMimeType(Buffer.from("RIFF0000WAVE", "ascii"))).toBe("image/png");
			expect(detectImageMimeType(Buffer.from("GIF88a", "ascii"))).toBe("image/png");
			expect(detectImageMimeType(Buffer.from("unknown-bytes", "ascii"))).toBe("image/png");
		});
	});

	describe("buildStructuredMessages", () => {
		it("builds serialized JSON user content when images are omitted or empty", () => {
			expect(buildStructuredMessages("Return JSON", { query: "usr" })).toEqual([
				{ role: "system", content: "Return JSON" },
				{ role: "user", content: '{\n  "query": "usr"\n}' },
			]);
			expect(buildStructuredMessages("Return JSON", { query: "usr" }, [])).toEqual([
				{ role: "system", content: "Return JSON" },
				{ role: "user", content: '{\n  "query": "usr"\n}' },
			]);
		});

		it("appends a JSON instruction when neither systemPrompt nor serialized input mentions json", () => {
			expect(buildStructuredMessages("sys", { message: "usr" })).toEqual([
				{ role: "system", content: "sys\n\nRespond with a valid JSON object." },
				{ role: "user", content: '{\n  "message": "usr"\n}' },
			]);
			expect(buildStructuredMessages("Return json", { message: "usr" })).toEqual([
				{ role: "system", content: "Return json" },
				{ role: "user", content: '{\n  "message": "usr"\n}' },
			]);
			expect(buildStructuredMessages("sys", { instruction: "Respond as JSON" })).toEqual([
				{ role: "system", content: "sys" },
				{ role: "user", content: '{\n  "instruction": "Respond as JSON"\n}' },
			]);
		});

		it("encodes each image buffer using its detected MIME type", () => {
			const messages = buildStructuredMessages("Return JSON", { task: "Read this menu" }, [
				JPEG_BUF,
				PNG_BUF,
				WEBP_BUF,
			]);

			expect(messages).toHaveLength(2);
			expect(messages[0]).toEqual({ role: "system", content: "Return JSON" });
			expect(messages[1]).toEqual({
				role: "user",
				content: [
					{ type: "text", text: '{\n  "task": "Read this menu"\n}' },
					{
						type: "image_url",
						image_url: { url: `data:image/jpeg;base64,${JPEG_BUF.toString("base64")}` },
					},
					{
						type: "image_url",
						image_url: { url: `data:image/png;base64,${PNG_BUF.toString("base64")}` },
					},
					{
						type: "image_url",
						image_url: { url: `data:image/webp;base64,${WEBP_BUF.toString("base64")}` },
					},
				],
			});
		});
	});

	describe("extractUsage", () => {
		it("returns zero counts when usage is undefined", () => {
			expect(extractUsage(undefined)).toEqual({
				cachedPromptTokens: 0,
				uncachedPromptTokens: 0,
				completionTokens: 0,
				reasoningTokens: 0,
			});
		});

		it("splits cached and uncached prompt tokens and extracts reasoning tokens", () => {
			const usage = {
				prompt_tokens: 120,
				completion_tokens: 45,
				total_tokens: 165,
				prompt_tokens_details: { cached_tokens: 80 },
				completion_tokens_details: { reasoning_tokens: 15 },
			} as OpenAI.Chat.Completions.ChatCompletion["usage"];

			expect(extractUsage(usage)).toEqual({
				cachedPromptTokens: 80,
				uncachedPromptTokens: 40,
				completionTokens: 45,
				reasoningTokens: 15,
			});
		});

		it("defaults cached and reasoning tokens to zero when details are absent", () => {
			const usage = {
				prompt_tokens: 50,
				completion_tokens: 20,
				total_tokens: 70,
			} as OpenAI.Chat.Completions.ChatCompletion["usage"];

			expect(extractUsage(usage)).toEqual({
				cachedPromptTokens: 0,
				uncachedPromptTokens: 50,
				completionTokens: 20,
				reasoningTokens: 0,
			});
		});
	});

	describe("parseJsonContent", () => {
		it("parses valid JSON strings and returns undefined otherwise", () => {
			expect(parseJsonContent('{"ok":true}')).toEqual({ ok: true });
			expect(parseJsonContent("{invalid json")).toBeUndefined();
			expect(parseJsonContent("")).toBeUndefined();
			expect(parseJsonContent(null)).toBeUndefined();
			expect(parseJsonContent(undefined)).toBeUndefined();
		});
	});

	describe("parseStructuredChoice", () => {
		it("maps choice content, parsed data, usage, finishReason, and model", () => {
			const completion = {
				id: "cmp-1",
				object: "chat.completion",
				created: 1700000000,
				model: "deepseek-chat",
				choices: [
					{
						index: 0,
						message: { role: "assistant", content: '{"status":"ok"}', refusal: null },
						logprobs: null,
						finish_reason: "stop",
					},
				],
				usage: {
					prompt_tokens: 30,
					completion_tokens: 10,
					total_tokens: 40,
				},
			} as OpenAI.Chat.Completions.ChatCompletion;

			expect(parseStructuredChoice(completion)).toEqual({
				rawContent: '{"status":"ok"}',
				data: { status: "ok" },
				usage: {
					cachedPromptTokens: 0,
					uncachedPromptTokens: 30,
					completionTokens: 10,
					reasoningTokens: 0,
				},
				finishReason: "stop",
				model: "deepseek-chat",
			});
		});

		it("extracts reasoning_content or reasoning fallback and omits empty reasoning", () => {
			const withReasoningContent = {
				id: "cmp-rc",
				object: "chat.completion",
				created: 1700000000,
				model: "deepseek-reasoner",
				choices: [
					{
						index: 0,
						finish_reason: "stop",
						logprobs: null,
						message: {
							role: "assistant",
							content: '{"status":"ok"}',
							reasoning_content: "Step-by-step verification CoT",
							refusal: null,
						},
					},
				],
			} as unknown as OpenAI.Chat.Completions.ChatCompletion;

			expect(parseStructuredChoice(withReasoningContent).reasoning).toBe(
				"Step-by-step verification CoT",
			);

			const withReasoningFallback = {
				id: "cmp-rf",
				object: "chat.completion",
				created: 1700000000,
				model: "deepseek-reasoner",
				choices: [
					{
						index: 0,
						finish_reason: "stop",
						logprobs: null,
						message: {
							role: "assistant",
							content: '{"status":"ok"}',
							reasoning: "Alt gateway reasoning field",
							refusal: null,
						},
					},
				],
			} as unknown as OpenAI.Chat.Completions.ChatCompletion;

			expect(parseStructuredChoice(withReasoningFallback).reasoning).toBe(
				"Alt gateway reasoning field",
			);

			const withWhitespaceReasoning = {
				id: "cmp-rw",
				object: "chat.completion",
				created: 1700000000,
				model: "deepseek-reasoner",
				choices: [
					{
						index: 0,
						finish_reason: "stop",
						logprobs: null,
						message: {
							role: "assistant",
							content: '{"status":"ok"}',
							reasoning_content: "   \n  ",
							refusal: null,
						},
					},
				],
			} as unknown as OpenAI.Chat.Completions.ChatCompletion;

			expect(parseStructuredChoice(withWhitespaceReasoning).reasoning).toBeUndefined();
		});

		it("handles missing choices safely", () => {
			const completion = {
				id: "cmp-2",
				object: "chat.completion",
				created: 1700000000,
				model: "deepseek-chat",
				choices: [],
			} as OpenAI.Chat.Completions.ChatCompletion;

			expect(parseStructuredChoice(completion)).toEqual({
				rawContent: "",
				data: undefined,
				usage: {
					cachedPromptTokens: 0,
					uncachedPromptTokens: 0,
					completionTokens: 0,
					reasoningTokens: 0,
				},
				finishReason: "stop",
				model: "deepseek-chat",
			});
		});
	});
});
