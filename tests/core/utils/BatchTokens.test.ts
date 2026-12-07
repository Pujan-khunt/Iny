import { describe, expect, it } from "vitest";
import { expandBatchTokens, parseBatchTokens } from "../../../src/core/utils/BatchTokens";

describe("BatchTokens", () => {
	describe("expandBatchTokens", () => {
		const expansionCases: ReadonlyArray<{
			readonly label: string;
			readonly input: readonly string[];
			readonly expected: readonly string[];
		}> = [
			{
				label: "maps admission years (2023–2026) to graduation years (2027–2030)",
				input: ["2023", "2024", "2025", "2026"],
				expected: ["2027", "2028", "2029", "2030"],
			},
			{
				label: "strips noise words and normalizes single cohort + section",
				input: ["Batch 2023", "2025 batch B", "group 2024 B", "2028A", "Batch C of 2029"],
				expected: ["2027", "2029 B", "2028 B", "2028 A", "2029 C"],
			},
			{
				label: "expands compound section shorthands (comma, space, &, and, of)",
				input: ["2029 A,C", "2029 A B", "2025 A, B & C", "Batch A and B of 2028"],
				expected: ["2029 A", "2029 C", "2029 B", "2028 A", "2028 B"],
			},
			{
				label: "expands multi-year shorthands",
				input: ["2028, 2027", "2023 & 2026"],
				expected: ["2028", "2027", "2030"],
			},
			{
				label: "preserves trimmed sentinels and empty strings untouched",
				input: ["  ALL_BATCHES  ", "ALL_OTHER_BATCHES", ""],
				expected: ["ALL_BATCHES", "ALL_OTHER_BATCHES", ""],
			},
			{
				label: "preserves noise-only or unrecognized strings unchanged without throwing",
				input: ["batch", "invalid", "2029 A, 2030 B"],
				expected: ["batch", "invalid", "2029 A, 2030 B"],
			},
			{
				label: "deduplicates expanded tokens while preserving first-seen order",
				input: ["2029 A,C", "2029 C", "2030", "2026"],
				expected: ["2029 A", "2029 C", "2030"],
			},
		];
		it.each(expansionCases)("$label", ({ input, expected }) => {
			expect(expandBatchTokens(input)).toEqual(expected);
		});
	});

	describe("parseBatchTokens", () => {
		it("accepts all canonical active cohorts, sentinels, and valid compound shorthands", () => {
			expect(
				parseBatchTokens([
					"2023",
					"2024 A, B",
					"2025 A, B & C",
					"2026 A, B, C, D, E",
					"2028",
					"2029",
					"2030",
					"ALL_BATCHES",
					"ALL_OTHER_BATCHES",
				]),
			).toEqual([
				"2027",
				"2028 A",
				"2028 B",
				"2029 A",
				"2029 B",
				"2029 C",
				"2030 A",
				"2030 B",
				"2030 C",
				"2030 D",
				"2030 E",
				"2028",
				"2029",
				"2030",
				"ALL_BATCHES",
				"ALL_OTHER_BATCHES",
			]);
		});

		const invalidCases: ReadonlyArray<{
			readonly label: string;
			readonly input: readonly unknown[];
			readonly expectedError: string;
		}> = [
			{
				label: "non-string entry",
				input: ["2029 A", 42],
				expectedError: "Invalid batch token: expected string",
			},
			{
				label: "year outside active cohorts (2022)",
				input: ["2022"],
				expectedError: 'Invalid batch token: "2022"',
			},
			{
				label: "year outside active cohorts (2031)",
				input: ["2031"],
				expectedError: 'Invalid batch token: "2031"',
			},
			{
				label: "non-existent section for cohort (2027 A)",
				input: ["2027 A"],
				expectedError: 'Invalid batch token: "2027 A"',
			},
			{
				label: "invalid section inside compound shorthand (2028 A, D)",
				input: ["2028 A, D"],
				expectedError: 'Invalid batch token: "2028 D"',
			},
			{
				label: "invalid section for 2030 (2030 F)",
				input: ["2030 F"],
				expectedError: 'Invalid batch token: "2030 F"',
			},
			{
				label: "empty string",
				input: [""],
				expectedError: 'Invalid batch token: ""',
			},
			{
				label: "noise-only string",
				input: ["batch"],
				expectedError: 'Invalid batch token: "batch"',
			},
			{
				label: "partial sentinel (ALL)",
				input: ["ALL"],
				expectedError: 'Invalid batch token: "ALL"',
			},
		];
		it.each(invalidCases)("rejects $label", ({ input, expectedError }) => {
			expect(() => parseBatchTokens(input)).toThrow(expectedError);
		});
	});
});
