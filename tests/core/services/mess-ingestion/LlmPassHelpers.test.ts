import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import { ExecutionAccumulator } from "../../../../src/core/services/mess-ingestion/ExecutionAccumulator";
import {
	buildSourceMetadata,
	parseLlmJson,
	recordLlmStep,
} from "../../../../src/core/services/mess-ingestion/LlmPassHelpers";

function createLlmResponse(overrides: Partial<JsonLLMResponse> = {}): JsonLLMResponse {
	return {
		rawContent: "{}",
		usage: {
			cachedPromptTokens: 100,
			uncachedPromptTokens: 20,
			completionTokens: 10,
			reasoningTokens: 5,
		},
		finishReason: "stop",
		model: "deepseek-flash",
		...overrides,
	};
}

describe("LlmPassHelpers", () => {
	describe("buildSourceMetadata", () => {
		it("includes only present fields and formats sentAt in IST when provided", () => {
			const sentAt = new Date("2026-11-20T10:00:00Z");
			expect(
				buildSourceMetadata(
					{
						textBody: "Lunch menu",
						extractedDocument: { kind: "pdf_text", text: "DAL FRY" },
					},
					sentAt,
				),
			).toEqual({
				sentAt: "2026-11-20 15:30 IST",
				textBody: "Lunch menu",
				pdfEmbeddedText: "DAL FRY",
			});

			const sheets = [{ name: "Sheet1", rows: [{ row: 1, cells: { A: "POHA" } }] }];
			expect(
				buildSourceMetadata(
					{
						textBody: "Weekly menu",
						extractedDocument: { kind: "spreadsheet", sheets },
					},
					sentAt,
				),
			).toEqual({
				sentAt: "2026-11-20 15:30 IST",
				textBody: "Weekly menu",
				spreadsheet: sheets,
			});

			expect(buildSourceMetadata({ textBody: null, extractedDocument: null })).toEqual({});
		});
	});

	describe("parseLlmJson", () => {
		const schema = z.object({ classification: z.enum(["menu", "unsupported"]) });

		it("validates res.data when present and falls back to rawContent JSON otherwise", () => {
			expect(
				parseLlmJson(createLlmResponse({ data: { classification: "menu" } }), schema, "Pass0"),
			).toEqual({ classification: "menu" });

			expect(
				parseLlmJson(
					createLlmResponse({
						data: undefined,
						rawContent: JSON.stringify({ classification: "unsupported" }),
					}),
					schema,
					"Pass0",
				),
			).toEqual({ classification: "unsupported" });
		});

		const errorCases: ReadonlyArray<{
			readonly label: string;
			readonly response: JsonLLMResponse;
			readonly expectedMessage: RegExp;
		}> = [
			{
				label: "empty response",
				response: createLlmResponse({ data: undefined, rawContent: "" }),
				expectedMessage: /Pass0: empty LLM response/,
			},
			{
				label: "invalid JSON in rawContent",
				response: createLlmResponse({ data: undefined, rawContent: "{bad-json" }),
				expectedMessage: /Pass0: invalid JSON in LLM response/,
			},
			{
				label: "field schema mismatch",
				response: createLlmResponse({ data: { classification: "other" } }),
				expectedMessage: /Pass0: classification:/,
			},
			{
				label: "root schema mismatch",
				response: createLlmResponse({ data: "not-an-object" }),
				expectedMessage: /Pass0: <root>:/,
			},
		];
		it.each(errorCases)("throws diagnostic error on $label", ({ response, expectedMessage }) => {
			expect(() => parseLlmJson(response, schema, "Pass0")).toThrow(expectedMessage);
		});
	});

	describe("recordLlmStep", () => {
		it("records step telemetry with explicit, CoT, JSON data, or null reasoning", () => {
			const acc = new ExecutionAccumulator();
			const startedAt = new Date("2026-11-18T02:00:00Z");
			const finishedAt = new Date("2026-11-18T02:00:01Z");

			recordLlmStep(acc, {
				stepNumber: 1,
				stepName: "classify",
				promptVersionId: 10,
				result: createLlmResponse({ reasoning: "CoT", data: { reasoning: "JSON" } }),
				startedAt,
				finishedAt,
				reasoningContent: "Override",
			});
			recordLlmStep(acc, {
				stepNumber: 2,
				stepName: "extract",
				promptVersionId: 11,
				result: createLlmResponse({ reasoning: "CoT", data: { reasoning: "JSON" } }),
				startedAt,
				finishedAt,
			});
			recordLlmStep(acc, {
				stepNumber: 3,
				stepName: "verify",
				promptVersionId: 12,
				result: createLlmResponse({ data: { reasoning: "JSON" } }),
				startedAt,
				finishedAt,
			});
			recordLlmStep(acc, {
				stepNumber: 4,
				stepName: "repair",
				promptVersionId: 13,
				result: createLlmResponse({ data: {} }),
				startedAt,
				finishedAt,
			});

			const steps = acc.getSteps();
			expect(steps.map((s) => s.reasoningContent)).toEqual(["Override", "CoT", "JSON", null]);
			expect(steps[0]?.costUsd).toBeGreaterThan(0);
		});
	});
});
