export type IngestionClassification = "menu" | "announcement" | "unsupported";
export type IngestionTerminalPhase = "classify" | "extract" | "verify" | "repair" | "gate";

export interface IngestionAuditStep {
	readonly stepNumber: number;
	readonly stepName: "classify" | "extract" | "verify" | "repair";
	readonly promptVersionId: number;
	readonly model: string;
	readonly startedAt: Date;
	readonly finishedAt: Date;
	readonly cachedPromptTokens: number;
	readonly uncachedPromptTokens: number;
	readonly reasoningTokens?: number;
	readonly outputTokens: number;
	readonly costUsd?: number;
	readonly finishReason: string;
	readonly responseContent: string;
	readonly reasoningContent?: string | null;
}

export interface IngestionAuditSummary {
	readonly classification: IngestionClassification | null;
	readonly inputText: string | null;
	readonly startedAt: Date;
	readonly totalDurationMs: number;
	readonly totalCostUsd: number;
	readonly steps: readonly IngestionAuditStep[];
}
