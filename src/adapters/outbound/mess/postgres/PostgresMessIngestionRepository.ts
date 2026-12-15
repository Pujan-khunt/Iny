/**
 * PostgreSQL and Drizzle adapter implementing `MessIngestionRepositoryPort`.
 * Atomically persists admitted menus (superseding conflicting active slots), operational
 * announcements, LLM audit trails (`mess_audits` / `mess_audit_steps`), and `mess_inbox`
 * state transitions guarded by the active `"processing"` claim.
 */

import { and, eq, or } from "drizzle-orm";
import type { MessAnnouncement } from "../../../../core/entities/MessAnnouncement";
import type {
	IngestionAuditSummary,
	IngestionTerminalPhase,
} from "../../../../core/entities/MessIngestionAudit";
import type { MessMeal } from "../../../../core/entities/MessMeal";
import type {
	MessIngestionOutcome,
	MessIngestionRepositoryPort,
} from "../../../../core/ports/MessIngestionRepositoryPort";
import type { Database, DatabaseTransaction } from "../../databaseSchemas";
import { messAnnouncements, messAuditSteps, messAudits, messInbox, messMeals } from "./schema";

interface RecordAuditParams {
	readonly messageId: string;
	readonly outcome: "accepted" | "rejected" | "failed";
	readonly terminalPhase: IngestionTerminalPhase;
	readonly errorMessage: string | null;
	readonly audit: IngestionAuditSummary;
	readonly processedAt: Date;
}

async function recordAudit(tx: DatabaseTransaction, params: RecordAuditParams): Promise<void> {
	const [auditRow] = await tx
		.insert(messAudits)
		.values({
			messageId: params.messageId,
			outcome: params.outcome,
			classification: params.audit.classification,
			terminalPhase: params.terminalPhase,
			inputText: params.audit.inputText,
			startedAt: params.audit.startedAt,
			processedAt: params.processedAt,
			totalDurationMs: params.audit.totalDurationMs,
			totalCostUsd: params.audit.totalCostUsd.toFixed(8),
			errorMessage: params.errorMessage,
		})
		.returning({ id: messAudits.id });

	if (!auditRow) {
		throw new Error("Failed to insert mess audit record");
	}

	if (params.audit.steps.length === 0) {
		return;
	}

	await tx.insert(messAuditSteps).values(
		params.audit.steps.map((step) => ({
			auditId: auditRow.id,
			stepNumber: step.stepNumber,
			stepName: step.stepName,
			promptVersionId: step.promptVersionId,
			model: step.model,
			startedAt: step.startedAt,
			finishedAt: step.finishedAt,
			cachedPromptTokens: step.cachedPromptTokens,
			uncachedPromptTokens: step.uncachedPromptTokens,
			reasoningTokens: step.reasoningTokens ?? 0,
			outputTokens: step.outputTokens,
			costUsd: (step.costUsd ?? 0).toFixed(8),
			finishReason: step.finishReason,
			responseContent: step.responseContent,
			reasoningContent: step.reasoningContent ?? null,
		})),
	);
}

async function updateProcessingInboxRow(
	executor: Database | DatabaseTransaction,
	messageId: string,
	values: {
		readonly status: "queued" | "completed" | "failed";
		readonly processedAt?: Date;
		readonly attemptCount?: number;
	},
): Promise<void> {
	const [updated] = await executor
		.update(messInbox)
		.set(values)
		.where(and(eq(messInbox.id, messageId), eq(messInbox.status, "processing")))
		.returning({ id: messInbox.id });

	if (!updated) {
		throw new Error(
			`Cannot commit outcome for mess_inbox job ${messageId}: missing or not in processing state`,
		);
	}
}

async function replaceMealsForMessage(
	tx: DatabaseTransaction,
	messageId: string,
	meals: readonly MessMeal[],
	supersededAt: Date,
): Promise<void> {
	await tx.delete(messMeals).where(eq(messMeals.messageId, messageId));
	if (meals.length === 0) {
		return;
	}

	await tx
		.update(messMeals)
		.set({ status: "superseded", supersededBy: messageId, supersededAt })
		.where(
			and(
				eq(messMeals.status, "active"),
				or(
					...meals.map((meal) =>
						and(
							eq(messMeals.mealDate, meal.mealDate),
							eq(messMeals.mealSlot, meal.mealSlot),
							eq(messMeals.vendor, meal.vendor),
						),
					),
				),
			),
		);

	await tx.insert(messMeals).values(
		meals.map((meal) => ({
			messageId,
			mealDate: meal.mealDate,
			mealSlot: meal.mealSlot,
			vendor: meal.vendor,
			items: [...meal.items],
			status: "active" as const,
		})),
	);
}

async function replaceAnnouncementsForMessage(
	tx: DatabaseTransaction,
	messageId: string,
	announcements: readonly MessAnnouncement[],
): Promise<void> {
	await tx.delete(messAnnouncements).where(eq(messAnnouncements.messageId, messageId));
	if (announcements.length === 0) {
		return;
	}

	await tx.insert(messAnnouncements).values(
		announcements.map((item) => ({
			messageId,
			mealDate: item.mealDate,
			mealSlot: item.mealSlot,
			vendor: item.vendor,
			announcementType: item.announcementType,
			details: item.details,
		})),
	);
}

/** Transactional PostgreSQL implementation of `MessIngestionRepositoryPort`. */
export class PostgresMessIngestionRepository implements MessIngestionRepositoryPort {
	constructor(private readonly db: Database) {}

	/** Persists the ingestion pipeline outcome, audit trail, and `mess_inbox` status transition. */
	async recordOutcome(outcome: MessIngestionOutcome): Promise<void> {
		if (outcome.kind === "retry") {
			await updateProcessingInboxRow(this.db, outcome.messageId, {
				status: "queued",
				attemptCount: outcome.attemptCount,
			});
			return;
		}

		await this.db.transaction(async (tx) => {
			const processedAt = new Date();

			switch (outcome.kind) {
				case "accepted_menu": {
					await updateProcessingInboxRow(tx, outcome.messageId, {
						status: "completed",
						processedAt,
					});
					await replaceMealsForMessage(tx, outcome.messageId, outcome.meals, processedAt);
					await recordAudit(tx, {
						messageId: outcome.messageId,
						outcome: "accepted",
						terminalPhase: "gate",
						errorMessage: null,
						audit: outcome.audit,
						processedAt,
					});
					return;
				}
				case "accepted_announcements": {
					await updateProcessingInboxRow(tx, outcome.messageId, {
						status: "completed",
						processedAt,
					});
					await replaceAnnouncementsForMessage(tx, outcome.messageId, outcome.announcements);
					await recordAudit(tx, {
						messageId: outcome.messageId,
						outcome: "accepted",
						terminalPhase: "gate",
						errorMessage: null,
						audit: outcome.audit,
						processedAt,
					});
					return;
				}
				case "rejected": {
					await updateProcessingInboxRow(tx, outcome.messageId, {
						status: "completed",
						processedAt,
					});
					await recordAudit(tx, {
						messageId: outcome.messageId,
						outcome: "rejected",
						terminalPhase: "classify",
						errorMessage: outcome.reason,
						audit: outcome.audit,
						processedAt,
					});
					return;
				}
				case "failed": {
					await updateProcessingInboxRow(tx, outcome.messageId, {
						status: "failed",
						processedAt,
					});
					await recordAudit(tx, {
						messageId: outcome.messageId,
						outcome: "failed",
						terminalPhase: outcome.terminalPhase,
						errorMessage: outcome.errorReason,
						audit: outcome.audit,
						processedAt,
					});
					return;
				}
			}
		});
	}
}
