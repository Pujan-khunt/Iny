export interface StepTelemetry {
	stepNumber: number;
	stepName: "classify" | "extract" | "verify" | "repair";
	promptVersionId: number;
	model: string;
	startedAt: Date;
	finishedAt: Date;
	cachedPromptTokens: number;
	uncachedPromptTokens: number;
	reasoningTokens: number;
	outputTokens: number;
	costUsd: number;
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

export class ExecutionAccumulator {
	private readonly steps: StepTelemetry[] = [];
	private readonly startTime = performance.now();

	recordStep(step: StepTelemetry): void {
		this.steps.push(step);
	}

	getTotalDurationMs(): number {
		return Math.round(performance.now() - this.startTime);
	}

	getAggregateTokens(): AggregateTokens {
		return this.steps.reduce(
			(acc, s) => ({
				cached: acc.cached + s.cachedPromptTokens,
				uncached: acc.uncached + s.uncachedPromptTokens,
				reasoning: acc.reasoning + s.reasoningTokens,
				output: acc.output + s.outputTokens,
				total:
					acc.total +
					s.cachedPromptTokens +
					s.uncachedPromptTokens +
					s.reasoningTokens +
					s.outputTokens,
			}),
			{ cached: 0, uncached: 0, reasoning: 0, output: 0, total: 0 },
		);
	}

	getTotalCostUsd(): number {
		return this.steps.reduce((acc, s) => acc + s.costUsd, 0);
	}

	getSteps(): readonly StepTelemetry[] {
		return this.steps;
	}
}
