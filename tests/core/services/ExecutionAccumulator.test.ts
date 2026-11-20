import { describe, it, expect } from "vitest";
import {
	ExecutionAccumulator,
	isDeepSeekPeak,
	calculateStepCostUsd,
} from "../../../src/core/services/ExecutionAccumulator";

describe("isDeepSeekPeak", () => {
	it("identifies weekday peak window 1 (01:00 - 04:00 UTC)", () => {
		// Wednesday 2026-11-18
		expect(isDeepSeekPeak(new Date("2026-11-18T01:00:00Z"))).toBe(true);
		expect(isDeepSeekPeak(new Date("2026-11-18T02:30:00Z"))).toBe(true);
		expect(isDeepSeekPeak(new Date("2026-11-18T03:59:59Z"))).toBe(true);
	});

	it("identifies weekday peak window 2 (06:00 - 10:00 UTC)", () => {
		// Wednesday 2026-11-18
		expect(isDeepSeekPeak(new Date("2026-11-18T06:00:00Z"))).toBe(true);
		expect(isDeepSeekPeak(new Date("2026-11-18T08:00:00Z"))).toBe(true);
		expect(isDeepSeekPeak(new Date("2026-11-18T09:59:59Z"))).toBe(true);
	});

	it("identifies weekday off-peak hours outside windows", () => {
		// Wednesday 2026-11-18
		expect(isDeepSeekPeak(new Date("2026-11-18T00:59:59Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-18T04:00:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-18T05:30:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-18T10:00:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-18T18:00:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-18T23:59:59Z"))).toBe(false);
	});

	it("treats entire weekends as off-peak regardless of time", () => {
		// Saturday 2026-11-21
		expect(isDeepSeekPeak(new Date("2026-11-21T02:00:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-21T07:00:00Z"))).toBe(false);
		// Sunday 2026-11-22
		expect(isDeepSeekPeak(new Date("2026-11-22T02:00:00Z"))).toBe(false);
		expect(isDeepSeekPeak(new Date("2026-11-22T08:30:00Z"))).toBe(false);
	});
});

describe("calculateStepCostUsd", () => {
	it("calculates cost accurately during peak hours", () => {
		const peakDate = new Date("2026-11-18T02:00:00Z");
		const cost = calculateStepCostUsd(
			{
				cachedPromptTokens: 100_000,
				uncachedPromptTokens: 20_000,
				reasoningTokens: 5_000,
				outputTokens: 10_000,
			},
			peakDate,
		);
		// (100_000*0.006 + 20_000*0.3 + 5_000*1.2 + 10_000*1.2) / 1_000_000 = 0.0246
		expect(cost).toBe(0.0246);
	});

	it("calculates cost accurately during off-peak hours", () => {
		const offPeakDate = new Date("2026-11-18T12:00:00Z");
		const cost = calculateStepCostUsd(
			{
				cachedPromptTokens: 100_000,
				uncachedPromptTokens: 20_000,
				reasoningTokens: 5_000,
				outputTokens: 10_000,
			},
			offPeakDate,
		);
		// (100_000*0.003 + 20_000*0.15 + 5_000*0.6 + 10_000*0.6) / 1_000_000 = 0.0123
		expect(cost).toBe(0.0123);
	});

	it("handles undefined reasoningTokens gracefully", () => {
		const peakDate = new Date("2026-11-18T02:00:00Z");
		const cost = calculateStepCostUsd(
			{
				cachedPromptTokens: 500_000,
				uncachedPromptTokens: 100_000,
				outputTokens: 50_000,
			},
			peakDate,
		);
		// (500_000*0.006 + 100_000*0.3 + 50_000*1.2) / 1_000_000 = 0.093
		expect(cost).toBe(0.093);
	});

	it("maintains micro-dollar precision rounded to 8 decimal places", () => {
		const peakDate = new Date("2026-11-18T02:00:00Z");
		// 5 cached tokens at peak: 5 * 0.006 / 1_000_000 = 0.00000003
		const cost = calculateStepCostUsd(
			{
				cachedPromptTokens: 5,
				uncachedPromptTokens: 0,
				outputTokens: 0,
			},
			peakDate,
		);
		expect(cost).toBe(0.00000003);
	});
});

describe("ExecutionAccumulator", () => {
	it("initializes with empty state and zero totals", () => {
		const accumulator = new ExecutionAccumulator();
		expect(accumulator.getSteps()).toHaveLength(0);
		expect(accumulator.getTotalCostUsd()).toBe(0);
		expect(accumulator.getAggregateTokens()).toEqual({
			cached: 0,
			uncached: 0,
			reasoning: 0,
			output: 0,
			total: 0,
		});
		expect(accumulator.getTotalDurationMs()).toBeGreaterThanOrEqual(0);
	});

	it("accumulates multiple steps and calculates total cost with micro-dollar accuracy", () => {
		const accumulator = new ExecutionAccumulator();

		accumulator.recordStep({
			stepNumber: 1,
			stepName: "classify",
			promptVersionId: 1,
			model: "deepseek-flash",
			startedAt: new Date("2026-11-18T02:00:00Z"),
			finishedAt: new Date("2026-11-18T02:00:01Z"),
			cachedPromptTokens: 10_000,
			uncachedPromptTokens: 1_000,
			reasoningTokens: 200,
			outputTokens: 500,
			costUsd: 0.0012,
			finishReason: "stop",
			responseContent: "menu",
		});

		// Second step without pre-set costUsd, should compute automatically using finishedAt (peak)
		accumulator.recordStep({
			stepNumber: 2,
			stepName: "extract",
			promptVersionId: 2,
			model: "deepseek-flash",
			startedAt: new Date("2026-11-18T02:00:01Z"),
			finishedAt: new Date("2026-11-18T02:00:03Z"),
			cachedPromptTokens: 100_000,
			uncachedPromptTokens: 20_000,
			reasoningTokens: 5_000,
			outputTokens: 10_000,
			finishReason: "stop",
			responseContent: "{}",
		});

		expect(accumulator.getSteps()).toHaveLength(2);

		const steps = accumulator.getSteps();
		expect(steps[0].costUsd).toBe(0.0012);
		expect(steps[1].costUsd).toBe(0.0246);

		expect(accumulator.getTotalCostUsd()).toBe(0.0258);

		const tokens = accumulator.getAggregateTokens();
		expect(tokens.cached).toBe(110_000);
		expect(tokens.uncached).toBe(21_000);
		expect(tokens.reasoning).toBe(5_200);
		expect(tokens.output).toBe(10_500);
		expect(tokens.total).toBe(146_700);
	});
});
