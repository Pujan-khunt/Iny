import { desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type {
	CreateAuditRecordParams,
	CreateAuditStepParams,
	MessAuditRecord,
	MessAuditStepRecord,
	MessAuditRepositoryPort,
} from "../../../../core/ports/MessAuditRepositoryPort";
import { messAudits, messAuditSteps } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;

function mapStepRows(steps: CreateAuditStepParams[], auditId: number) {
	return steps.map((s) => ({
		auditId,
		stepNumber: s.stepNumber,
		stepName: s.stepName,
		promptVersionId: s.promptVersionId,
		model: s.model,
		startedAt: s.startedAt,
		finishedAt: s.finishedAt,
		cachedPromptTokens: s.cachedPromptTokens,
		uncachedPromptTokens: s.uncachedPromptTokens,
		reasoningTokens: s.reasoningTokens,
		outputTokens: s.outputTokens,
		costUsd: String(s.costUsd),
		finishReason: s.finishReason,
		responseContent: s.responseContent,
		reasoningContent: s.reasoningContent ?? null,
	}));
}

export class PostgresMessAuditAdapter implements MessAuditRepositoryPort {
	constructor(private readonly db: PgDb) {}

	async createAudit(
		audit: CreateAuditRecordParams,
		steps?: CreateAuditStepParams[],
	): Promise<{ id: number }> {
		const messageId = audit.messageId || audit.inboxId;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return (this.db as any).transaction(async (tx: any) => {
			const [inserted] = await tx
				.insert(messAudits)
				.values({
					messageId,
					outcome: audit.outcome,
					classification: audit.classification,
					terminalPhase: audit.terminalPhase,
					inputText: audit.inputText,
					startedAt: audit.startedAt,
					processedAt: audit.processedAt ?? new Date(),
					totalDurationMs: audit.totalDurationMs,
					totalCostUsd: String(audit.totalCostUsd),
					errorMessage: audit.errorMessage ?? null,
				})
				.returning({ id: messAudits.id });

			if (steps && steps.length > 0) {
				await tx.insert(messAuditSteps).values(mapStepRows(steps, inserted.id));
			}

			return { id: Number(inserted.id) };
		});
	}

	async getLatestAuditByMessageId(messageId: string): Promise<MessAuditRecord | null> {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const [row] = await (this.db as any)
			.select()
			.from(messAudits)
			.where(eq(messAudits.messageId, messageId))
			.orderBy(desc(messAudits.processedAt), desc(messAudits.id))
			.limit(1);

		if (!row) return null;
		return {
			id: Number(row.id),
			inboxId: row.messageId,
			messageId: row.messageId,
			outcome: row.outcome,
			classification: row.classification,
			terminalPhase: row.terminalPhase,
			inputText: row.inputText,
			startedAt: row.startedAt,
			processedAt: row.processedAt,
			totalDurationMs: row.totalDurationMs,
			totalCostUsd: row.totalCostUsd,
			errorMessage: row.errorMessage,
		};
	}

	async getAuditStepsByAuditId(auditId: number): Promise<MessAuditStepRecord[]> {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const rows = await (this.db as any)
			.select()
			.from(messAuditSteps)
			.where(eq(messAuditSteps.auditId, auditId));

		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		return rows.map((r: any) => ({
			id: Number(r.id),
			auditId: Number(r.auditId),
			stepNumber: r.stepNumber,
			stepName: r.stepName,
			promptVersionId: r.promptVersionId,
			model: r.model,
			startedAt: r.startedAt,
			finishedAt: r.finishedAt,
			durationMs: r.durationMs,
			cachedPromptTokens: r.cachedPromptTokens,
			uncachedPromptTokens: r.uncachedPromptTokens,
			reasoningTokens: r.reasoningTokens,
			outputTokens: r.outputTokens,
			totalTokens: r.totalTokens,
			costUsd: r.costUsd,
			finishReason: r.finishReason,
			responseContent: r.responseContent,
			reasoningContent: r.reasoningContent,
		}));
	}
}
