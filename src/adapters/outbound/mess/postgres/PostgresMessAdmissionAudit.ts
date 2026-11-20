import type { PipelineContext } from "../../../../core/entities/PipelineContext";
import { messAudits, messAuditSteps } from "./schema";

export type TerminalPhase = "classify" | "extract" | "verify" | "repair" | "gate";

export async function recordAdmissionAudit(
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	tx: any,
	ctx: PipelineContext,
	id: string,
	outcome: "accepted" | "rejected" | "failed",
	terminalPhase: TerminalPhase,
	errorMessage: string | null,
): Promise<void> {
	const [audit] = await tx
		.insert(messAudits)
		.values({
			messageId: id,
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
