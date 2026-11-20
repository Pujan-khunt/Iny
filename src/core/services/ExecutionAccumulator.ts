export interface StepTokens {
	cachedPromptTokens: number;
	uncachedPromptTokens: number;
	reasoningTokens?: number;
	outputTokens: number;
}

export interface StepTelemetry extends StepTokens {
	stepNumber: number;
	stepName: "classify" | "extract" | "verify" | "repair";
	promptVersionId: number;
	model: string;
	startedAt: Date;
	finishedAt: Date;
	costUsd?: number;
	finishReason: string;
	responseContent: string;
	reasoningContent?: string | null;
}

export interface AggregateTokens {
	cached: number;
	uncached: number;
	reasoning: number;
	output: number;
	total: number;
}

export function isDeepSeekPeak(timestamp: Date): boolean {
	const day = timestamp.getUTCDay();
	if (day === 0 || day === 6) return false;
	const minutes = timestamp.getUTCHours() * 60 + timestamp.getUTCMinutes();
	return (minutes >= 60 && minutes < 240) || (minutes >= 360 && minutes < 600);
}

export function calculateStepCostUsd(tokens: StepTokens, timestamp: Date): number {
	const peak = isDeepSeekPeak(timestamp);
	const cRate = peak ? 0.006 : 0.003;
	const uRate = peak ? 0.3 : 0.15;
	const oRate = peak ? 1.2 : 0.6;
	const cost =
		tokens.cachedPromptTokens * cRate +
		tokens.uncachedPromptTokens * uRate +
		((tokens.reasoningTokens ?? 0) + tokens.outputTokens) * oRate;
	return Number((cost / 1_000_000).toFixed(8));
}

export class ExecutionAccumulator {
	private readonly steps: StepTelemetry[] = [];
	private readonly startTime = performance.now();

	recordStep(step: StepTelemetry): void {
		const costUsd = step.costUsd ?? calculateStepCostUsd(step, step.finishedAt);
		this.steps.push({ ...step, costUsd });
	}

	getTotalDurationMs(): number {
		return Math.round(performance.now() - this.startTime);
	}

	getAggregateTokens(): AggregateTokens {
		let cached = 0,
			uncached = 0,
			reasoning = 0,
			output = 0;
		for (const s of this.steps) {
			cached += s.cachedPromptTokens;
			uncached += s.uncachedPromptTokens;
			reasoning += s.reasoningTokens ?? 0;
			output += s.outputTokens;
		}
		const total = cached + uncached + reasoning + output;
		return { cached, uncached, reasoning, output, total };
	}

	getTotalCostUsd(): number {
		let total = 0;
		for (const s of this.steps) total += s.costUsd ?? 0;
		return Number(total.toFixed(8));
	}

	getSteps(): readonly StepTelemetry[] {
		return this.steps;
	}
}
