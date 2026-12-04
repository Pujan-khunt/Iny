import { describe, expect, it } from "vitest";
import {
	BatchTokenNormalizer,
	VALID_BATCH_TOKENS,
	expandBatchToken,
	expandBatchTokens,
	normalizeBatchToken,
	parseBatchToken,
	parseBatchTokens,
} from "../../../src/core/services/BatchTokenNormalizer";

describe("BatchTokenNormalizer", () => {
	describe("normalize", () => {
		it("normalizes admission cohorts to graduation cohorts (+4 years)", () => {
			expect(BatchTokenNormalizer.normalize("2023")).toBe("2027");
			expect(BatchTokenNormalizer.normalize("2024")).toBe("2028");
			expect(BatchTokenNormalizer.normalize("2025")).toBe("2029");
			expect(BatchTokenNormalizer.normalize("2026")).toBe("2030");
		});

		it("normalizes admission cohorts with section variants", () => {
			expect(BatchTokenNormalizer.normalize("2024 B")).toBe("2028 B");
			expect(BatchTokenNormalizer.normalize("2025 batch B")).toBe("2029 B");
			expect(BatchTokenNormalizer.normalize("Batch 2023")).toBe("2027");
			expect(BatchTokenNormalizer.normalize("group 2024 B")).toBe("2028 B");
			expect(BatchTokenNormalizer.normalize("2026 C")).toBe("2030 C");
		});

		it("preserves already-normalized graduation cohorts while stripping noise", () => {
			expect(BatchTokenNormalizer.normalize("2028")).toBe("2028");
			expect(BatchTokenNormalizer.normalize("2028 batch A")).toBe("2028 A");
			expect(BatchTokenNormalizer.normalize("2029 C")).toBe("2029 C");
			expect(BatchTokenNormalizer.normalize("2030")).toBe("2030");
		});

		it("preserves ALL_BATCHES and ALL_OTHER_BATCHES", () => {
			expect(BatchTokenNormalizer.normalize("ALL_BATCHES")).toBe("ALL_BATCHES");
			expect(BatchTokenNormalizer.normalize("ALL_OTHER_BATCHES")).toBe("ALL_OTHER_BATCHES");
			expect(BatchTokenNormalizer.normalize("  ALL_BATCHES  ")).toBe("ALL_BATCHES");
		});

		it("handles normalizeBatchToken alias function identically", () => {
			expect(normalizeBatchToken("2024 B")).toBe("2028 B");
			expect(normalizeBatchToken("2025 batch B")).toBe("2029 B");
		});
	});

	describe("expandBatchToken & expandBatchTokens", () => {
		it("expands compound section shorthands into atomic tokens", () => {
			expect(expandBatchToken("2029 A,C")).toEqual(["2029 A", "2029 C"]);
			expect(expandBatchToken("2029 A, C")).toEqual(["2029 A", "2029 C"]);
			expect(expandBatchToken("2029 A B")).toEqual(["2029 A", "2029 B"]);
			expect(expandBatchToken("2029 A & C")).toEqual(["2029 A", "2029 C"]);
			expect(expandBatchToken("2029 A and C")).toEqual(["2029 A", "2029 C"]);
			expect(expandBatchToken("2025 A, B & C")).toEqual(["2029 A", "2029 B", "2029 C"]);
			expect(expandBatchToken("Batch B of 2029")).toEqual(["2029 B"]);
			expect(expandBatchToken("Batch A & B of 2028")).toEqual(["2028 A", "2028 B"]);
			expect(expandBatchToken("2028, 2027")).toEqual(["2028", "2027"]);
		});

		it("deduplicates expanded arrays preserving first-seen order", () => {
			expect(expandBatchTokens(["2029 A,C", "2029 C", "2030", "2026"])).toEqual([
				"2029 A",
				"2029 C",
				"2030",
			]);
		});
	});

	describe("parseBatchToken & parseBatchTokens", () => {
		it("accepts every token in VALID_BATCH_TOKENS and admission equivalents", () => {
			for (const token of VALID_BATCH_TOKENS) {
				expect(parseBatchToken(token)).toBe(token);
			}
			expect(parseBatchToken("2024 B")).toBe("2028 B");
			expect(parseBatchToken("2025 batch B")).toBe("2029 B");
			expect(parseBatchToken("2023")).toBe("2027");
			expect(parseBatchToken("2026")).toBe("2030");
		});

		it("rejects non-existent cohort/section combinations and invalid values", () => {
			expect(() => parseBatchToken(123)).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2022")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2031")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2027 A")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2028 C")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2028 D")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2024 D")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2029 D")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2030 F")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("invalid")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("ALL")).toThrow(/Invalid batch token/);
		});

		it("expands compound valid tokens and rejects compound strings containing invalid sections", () => {
			expect(parseBatchTokens(["2030", "2029 A,C"])).toEqual(["2030", "2029 A", "2029 C"]);
			expect(() => parseBatchTokens(["2028 A, D"])).toThrow(/Invalid batch token: "2028 D"/);
			expect(() => parseBatchTokens(["2029 A", 42])).toThrow(
				/Invalid batch token: expected string/,
			);
		});
	});
});
