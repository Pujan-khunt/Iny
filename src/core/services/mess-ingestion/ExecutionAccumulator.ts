/**
 * Accumulates per-step LLM audit telemetry, elapsed pipeline duration, and DeepSeek USD cost
 * for a single food ingestion job execution.
 */
import type { IngestionAuditStep } from "../../entities/MessIngestionAudit";

export interface StepTokens {
	readonly cachedPromptTokens: number;
	readonly uncachedPromptTokens: number;
	readonly reasoningTokens?: number;
	readonly outputTokens: number;
}

/**
 * Returns true during DeepSeek's weekday peak UTC windows (01:00–04:00 & 06:00–10:00 UTC).
 */
export function isDeepSeekPeak(timestamp: Date): boolean {
	const day = timestamp.getUTCDay();
	if (day === 0 || day === 6) return false;
	const minutes = timestamp.getUTCHours() * 60 + timestamp.getUTCMinutes();
	return (minutes >= 60 && minutes < 240) || (minutes >= 360 && minutes < 600);
}

/** Calculates DeepSeek API cost in USD for a single LLM step rounded to 8 decimal places. */
export function calculateStepCostUsd(tokens: StepTokens, timestamp: Date): number {
	// DeepSeek discounts off-peak rates by 50% outside weekday peak UTC windows.
	const peak = isDeepSeekPeak(timestamp);
	const cachedRate = peak ? 0.006 : 0.003;
	const uncachedRate = peak ? 0.3 : 0.15;
	const outputRate = peak ? 1.2 : 0.6;
	const cost =
		tokens.cachedPromptTokens * cachedRate +
		tokens.uncachedPromptTokens * uncachedRate +
		((tokens.reasoningTokens ?? 0) + tokens.outputTokens) * outputRate;
	return Number((cost / 1_000_000).toFixed(8));
}

export class ExecutionAccumulator {
	private readonly steps: IngestionAuditStep[] = [];
	private readonly startTime = performance.now();

	recordStep(step: IngestionAuditStep): void {
		const costUsd = step.costUsd ?? calculateStepCostUsd(step, step.finishedAt);
		this.steps.push({ ...step, costUsd });
	}

	getTotalDurationMs(): number {
		return Math.round(performance.now() - this.startTime);
	}

	getTotalCostUsd(): number {
		let total = 0;
		for (const s of this.steps) total += s.costUsd ?? 0;
		return Number(total.toFixed(8));
	}

	getSteps(): readonly IngestionAuditStep[] {
		return this.steps;
	}
}
