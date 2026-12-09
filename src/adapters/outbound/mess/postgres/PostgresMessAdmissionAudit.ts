/**
 * Transactional persistence helper that inserts `mess_audits` and `mess_audit_steps`
 * rows inside a `PostgresMessIngestionRepository` database transaction.
 */

import type {
	IngestionAuditSummary,
	IngestionTerminalPhase,
} from "../../../../core/entities/MessIngestionAudit";
import type { DatabaseTransaction } from "../../databaseSchemas";
import { messAudits, messAuditSteps } from "./schema";

export interface RecordAdmissionAuditParams {
	readonly messageId: string;
	readonly outcome: "accepted" | "rejected" | "failed";
	readonly terminalPhase: IngestionTerminalPhase;
	readonly errorMessage: string | null;
	readonly audit: IngestionAuditSummary;
}

/** Inserts the summary audit row and any recorded LLM execution step rows within `tx`. */
export async function recordAdmissionAudit(
	tx: DatabaseTransaction,
	params: RecordAdmissionAuditParams,
): Promise<void> {
	const [auditRow] = await tx
		.insert(messAudits)
		.values({
			messageId: params.messageId,
			outcome: params.outcome,
			classification: params.audit.classification,
			terminalPhase: params.terminalPhase,
			inputText: params.audit.inputText,
			startedAt: params.audit.startedAt,
			processedAt: new Date(),
			totalDurationMs: params.audit.totalDurationMs,
			totalCostUsd: params.audit.totalCostUsd.toFixed(8),
			errorMessage: params.errorMessage,
		})
		.returning({ id: messAudits.id });

	if (!auditRow) {
		throw new Error("Failed to insert mess audit record");
	}

	if (params.audit.steps.length > 0) {
		const stepRows = params.audit.steps.map((s) => ({
			...s,
			auditId: auditRow.id,
			costUsd: (s.costUsd ?? 0).toFixed(8),
			reasoningTokens: s.reasoningTokens ?? 0,
			reasoningContent: s.reasoningContent ?? null,
		}));
		await tx.insert(messAuditSteps).values(stepRows);
	}
}
