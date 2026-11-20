export interface CreateAuditRecordParams {
	inboxId: string;
	messageId?: string;
	outcome: "accepted" | "rejected" | "failed";
	classification: "menu" | "announcement" | "unsupported" | null;
	terminalPhase: "classify" | "extract" | "verify" | "repair" | "gate";
	inputText: string | null;
	startedAt: Date;
	processedAt?: Date;
	totalDurationMs: number;
	totalCostUsd: string | number;
	errorMessage?: string | null;
}

export interface CreateAuditStepParams {
	stepNumber: number;
	stepName: "classify" | "extract" | "verify" | "repair" | "gate";
	promptVersionId: number;
	model: string;
	startedAt: Date;
	finishedAt: Date;
	cachedPromptTokens: number;
	uncachedPromptTokens: number;
	reasoningTokens: number;
	outputTokens: number;
	costUsd: string | number;
	finishReason: string;
	responseContent: string;
	reasoningContent?: string | null;
}

export interface MessAuditRecord extends CreateAuditRecordParams {
	id: number;
	inboxId: string;
	processedAt: Date;
}

export interface MessAuditStepRecord extends CreateAuditStepParams {
	id: number;
	auditId: number;
	durationMs: number;
	totalTokens: number;
}

export interface MessAuditRepositoryPort {
	createAudit(
		audit: CreateAuditRecordParams,
		steps?: CreateAuditStepParams[],
	): Promise<{ id: number }>;
	getLatestAuditByMessageId(messageId: string): Promise<MessAuditRecord | null>;
	getAuditSteps(auditId: number): Promise<MessAuditStepRecord[]>;
}
