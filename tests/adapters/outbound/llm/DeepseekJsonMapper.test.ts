import type OpenAI from "openai";
import { describe, it, expect } from "vitest";
import {
	buildJsonMessages,
	detectImageMimeType,
	extractUsage,
	parseJsonContent,
	parseJsonResponse,
} from "../../../../src/adapters/outbound/llm/DeepseekJsonMapper";
import { LLMError } from "../../../../src/core/errors/LLMErrors";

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

describe("DeepseekJsonMapper", () => {
	describe("detectImageMimeType", () => {
		const knownCases = [
			{ label: "PNG", buffer: PNG_BUF, expected: "image/png" },
			{ label: "JPEG", buffer: JPEG_BUF, expected: "image/jpeg" },
			{ label: "WebP", buffer: WEBP_BUF, expected: "image/webp" },
			{ label: "GIF87a", buffer: GIF87_BUF, expected: "image/gif" },
			{ label: "GIF89a", buffer: GIF89_BUF, expected: "image/gif" },
		] as const;

		it.each(knownCases)("detects $label magic bytes as $expected", ({ buffer, expected }) => {
			expect(detectImageMimeType(buffer)).toBe(expected);
		});

		const fallbackCases = [
			{ label: "empty buffer", buffer: Buffer.alloc(0) },
			{ label: "truncated JPEG", buffer: Buffer.from([0xff, 0xd8]) },
			{ label: "truncated PNG", buffer: PNG_BUF.subarray(0, 7) },
			{ label: "RIFF non-WebP (WAVE)", buffer: Buffer.from("RIFF0000WAVE", "ascii") },
			{ label: "invalid GIF88a", buffer: Buffer.from("GIF88a", "ascii") },
			{ label: "unknown bytes", buffer: Buffer.from("unknown-bytes", "ascii") },
		] as const;

		it.each(fallbackCases)("falls back to image/png for $label", ({ buffer }) => {
			expect(detectImageMimeType(buffer)).toBe("image/png");
		});
	});

	describe("buildJsonMessages", () => {
		it("builds serialized JSON user content when images are omitted or empty", () => {
			expect(buildJsonMessages("Return JSON", { query: "usr" })).toEqual([
				{ role: "system", content: "Return JSON" },
				{ role: "user", content: '{\n  "query": "usr"\n}' },
			]);
			expect(buildJsonMessages("Return JSON", { query: "usr" }, [])).toEqual([
				{ role: "system", content: "Return JSON" },
				{ role: "user", content: '{\n  "query": "usr"\n}' },
			]);
		});

		it("appends plain JSON instruction only when systemPrompt lacks the word json", () => {
			expect(buildJsonMessages("sys", { instruction: "Respond as JSON" })).toEqual([
				{ role: "system", content: "sys\n\nRespond with a valid JSON object." },
				{ role: "user", content: '{\n  "instruction": "Respond as JSON"\n}' },
			]);
			expect(buildJsonMessages("Return json", { message: "usr" })).toEqual([
				{ role: "system", content: "Return json" },
				{ role: "user", content: '{\n  "message": "usr"\n}' },
			]);
		});

		it("encodes each image buffer using its detected MIME type", () => {
			const messages = buildJsonMessages("Return JSON", { task: "Read this menu" }, [
				JPEG_BUF,
				PNG_BUF,
				WEBP_BUF,
			]);

			expect(messages).toEqual([
				{ role: "system", content: "Return JSON" },
				{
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
				},
			]);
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
			const usage: OpenAI.CompletionUsage = {
				prompt_tokens: 120,
				completion_tokens: 45,
				total_tokens: 165,
				prompt_tokens_details: { cached_tokens: 80 },
				completion_tokens_details: { reasoning_tokens: 15 },
			};

			expect(extractUsage(usage)).toEqual({
				cachedPromptTokens: 80,
				uncachedPromptTokens: 40,
				completionTokens: 45,
				reasoningTokens: 15,
			});
		});

		it("defaults missing details to zero and clamps negative uncached tokens", () => {
			expect(
				extractUsage({
					prompt_tokens: 50,
					completion_tokens: 20,
					total_tokens: 70,
				}),
			).toEqual({
				cachedPromptTokens: 0,
				uncachedPromptTokens: 50,
				completionTokens: 20,
				reasoningTokens: 0,
			});

			expect(
				extractUsage({
					prompt_tokens: 10,
					completion_tokens: 5,
					total_tokens: 15,
					prompt_tokens_details: { cached_tokens: 25 },
				}),
			).toEqual({
				cachedPromptTokens: 25,
				uncachedPromptTokens: 0,
				completionTokens: 5,
				reasoningTokens: 0,
			});
		});
	});

	describe("parseJsonContent", () => {
		const parseCases = [
			{ label: "valid JSON object", input: '{"ok":true}', expected: { ok: true } },
			{ label: "invalid JSON", input: "{invalid json", expected: undefined },
			{ label: "empty string", input: "", expected: undefined },
			{ label: "whitespace only", input: "   \n ", expected: undefined },
			{ label: "null", input: null, expected: undefined },
			{ label: "undefined", input: undefined, expected: undefined },
		] as const;

		it.each(parseCases)("handles $label", ({ input, expected }) => {
			expect(parseJsonContent(input)).toEqual(expected);
		});
	});

	describe("parseJsonResponse", () => {
		it("maps choice content, parsed data, usage, finishReason, and model", () => {
			const completion: OpenAI.Chat.Completions.ChatCompletion = {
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
			};

			expect(parseJsonResponse(completion)).toEqual({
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

		it("extracts reasoning_content or reasoning fallback and omits blank reasoning", () => {
			const makeReasonedCompletion = (
				extra: Record<string, unknown>,
			): OpenAI.Chat.Completions.ChatCompletion =>
				({
					id: "cmp-r",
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
								refusal: null,
								...extra,
							},
						},
					],
				}) as unknown as OpenAI.Chat.Completions.ChatCompletion;

			expect(
				parseJsonResponse(makeReasonedCompletion({ reasoning_content: "Step-by-step CoT" }))
					.reasoning,
			).toBe("Step-by-step CoT");
			expect(
				parseJsonResponse(makeReasonedCompletion({ reasoning: "Alt gateway field" })).reasoning,
			).toBe("Alt gateway field");
			expect(
				parseJsonResponse(makeReasonedCompletion({ reasoning_content: "   \n  " })).reasoning,
			).toBeUndefined();
		});

		it("throws LLMError when choices array is empty or message is missing", () => {
			expect(() =>
				parseJsonResponse({
					id: "cmp-empty",
					object: "chat.completion",
					created: 1700000000,
					model: "deepseek-chat",
					choices: [],
				}),
			).toThrow(LLMError);
			expect(() =>
				parseJsonResponse({
					choices: [{}],
				} as unknown as OpenAI.Chat.Completions.ChatCompletion),
			).toThrow(LLMError);
			expect(() =>
				parseJsonResponse({} as unknown as OpenAI.Chat.Completions.ChatCompletion),
			).toThrow(LLMError);
		});
	});
});
