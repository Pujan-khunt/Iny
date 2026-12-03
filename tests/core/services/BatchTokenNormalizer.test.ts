import { describe, expect, it } from "vitest";
import {
	BatchTokenNormalizer,
	parseBatchToken,
	normalizeBatchToken,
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
			expect(BatchTokenNormalizer.normalize("2024 C")).toBe("2028 C");
			expect(BatchTokenNormalizer.normalize("2025 batch B")).toBe("2029 B");
			expect(BatchTokenNormalizer.normalize("Batch 2023")).toBe("2027");
			expect(BatchTokenNormalizer.normalize("group 2024 B")).toBe("2028 B");
			expect(BatchTokenNormalizer.normalize("2026 C")).toBe("2030 C");
		});

		it("preserves already-normalized graduation cohorts while stripping noise", () => {
			expect(BatchTokenNormalizer.normalize("2028")).toBe("2028");
			expect(BatchTokenNormalizer.normalize("2028 batch A")).toBe("2028 A");
			expect(BatchTokenNormalizer.normalize("2029 D")).toBe("2029 D");
			expect(BatchTokenNormalizer.normalize("2030")).toBe("2030");
		});

		it("preserves ALL_BATCHES and ALL_OTHER_BATCHES", () => {
			expect(BatchTokenNormalizer.normalize("ALL_BATCHES")).toBe("ALL_BATCHES");
			expect(BatchTokenNormalizer.normalize("ALL_OTHER_BATCHES")).toBe("ALL_OTHER_BATCHES");
			expect(BatchTokenNormalizer.normalize("  ALL_BATCHES  ")).toBe("ALL_BATCHES");
		});

		it("handles normalizeBatchToken alias function identically", () => {
			expect(normalizeBatchToken("2024 C")).toBe("2028 C");
			expect(normalizeBatchToken("2025 batch B")).toBe("2029 B");
		});
	});

	describe("parseBatchToken", () => {
		it("accepts and normalizes valid tokens", () => {
			expect(parseBatchToken("2024 C")).toBe("2028 C");
			expect(parseBatchToken("2025 batch B")).toBe("2029 B");
			expect(parseBatchToken("2023")).toBe("2027");
			expect(parseBatchToken("2026")).toBe("2030");
			expect(parseBatchToken("2028 A")).toBe("2028 A");
			expect(parseBatchToken("ALL_BATCHES")).toBe("ALL_BATCHES");
			expect(parseBatchToken("ALL_OTHER_BATCHES")).toBe("ALL_OTHER_BATCHES");
		});

		it("rejects invalid formats and non-string values", () => {
			expect(() => parseBatchToken(123)).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2022")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2031")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2028 Z")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("invalid")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("2028 F")).toThrow(/Invalid batch token/);
			expect(() => parseBatchToken("ALL")).toThrow(/Invalid batch token/);
		});
	});
});
