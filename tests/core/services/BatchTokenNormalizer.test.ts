import { describe, expect, it } from "vitest";
import {
	BatchTokenNormalizer,
	batchTokenSchema,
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

	describe("batchTokenSchema", () => {
		it("accepts and preprocesses valid tokens", () => {
			expect(batchTokenSchema.parse("2024 C")).toBe("2028 C");
			expect(batchTokenSchema.parse("2025 batch B")).toBe("2029 B");
			expect(batchTokenSchema.parse("2023")).toBe("2027");
			expect(batchTokenSchema.parse("2026")).toBe("2030");
			expect(batchTokenSchema.parse("2028 A")).toBe("2028 A");
			expect(batchTokenSchema.parse("ALL_BATCHES")).toBe("ALL_BATCHES");
			expect(batchTokenSchema.parse("ALL_OTHER_BATCHES")).toBe("ALL_OTHER_BATCHES");
		});

		it("rejects invalid formats", () => {
			expect(() => batchTokenSchema.parse("2022")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("2031")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("2028 Z")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("invalid")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("2028 F")).toThrow(/Invalid batch token/);
			expect(() => batchTokenSchema.parse("ALL")).toThrow(/Invalid batch token/);
		});
	});
});
