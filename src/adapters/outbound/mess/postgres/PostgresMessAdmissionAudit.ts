/**
 * Transactional persistence helper that inserts `mess_audits` and `mess_audit_steps`
 * rows inside a `PostgresMessAdmissionCommitterAdapter` database transaction.
 */

import type { PipelineContext } from "../../../../core/entities/PipelineContext";
import type { DatabaseTransaction } from "../../databaseSchemas";
import { messAudits, messAuditSteps } from "./schema";

export type TerminalPhase = "classify" | "extract" | "verify" | "repair" | "gate";

/** Inserts the summary audit row and any recorded LLM execution step rows within `tx`. */
export async function recordAdmissionAudit(
	tx: DatabaseTransaction,
	ctx: PipelineContext,
	messageId: string,
	outcome: "accepted" | "rejected" | "failed",
	terminalPhase: TerminalPhase,
	errorMessage: string | null,
): Promise<void> {
	const [audit] = await tx
		.insert(messAudits)
		.values({
			messageId,
			outcome,
			classification: ctx.classification,
			terminalPhase,
			inputText: ctx.job.textBody,
			startedAt: ctx.job.sentAt,
			processedAt: new Date(),
			totalDurationMs: ctx.accumulator.getTotalDurationMs(),
			totalCostUsd: ctx.accumulator.getTotalCostUsd().toFixed(8),
			errorMessage,
		})
		.returning({ id: messAudits.id });

	if (!audit) {
		throw new Error("Failed to insert mess audit record");
	}

	const steps = ctx.accumulator.getSteps();
	if (steps.length > 0) {
		const stepRows = steps.map((s) => ({
			...s,
			auditId: audit.id,
			costUsd: (s.costUsd ?? 0).toFixed(8),
			reasoningTokens: s.reasoningTokens ?? 0,
			reasoningContent: s.reasoningContent ?? null,
		}));
		await tx.insert(messAuditSteps).values(stepRows);
	}
}
