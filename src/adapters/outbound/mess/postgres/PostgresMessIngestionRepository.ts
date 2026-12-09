/**
 * PostgreSQL and Drizzle adapter implementing `MessIngestionRepositoryPort`.
 * Atomically persists admitted menus (superseding conflicting active slots), operational
 * announcements, LLM audit trails, and `mess_inbox` job status transitions.
 */

import { and, eq } from "drizzle-orm";
import type { MessAnnouncement } from "../../../../core/entities/MessAnnouncement";
import type { MessMeal } from "../../../../core/entities/MessMeal";
import type {
	MessIngestionOutcome,
	MessIngestionRepositoryPort,
} from "../../../../core/ports/MessIngestionRepositoryPort";
import type { Database, DatabaseTransaction } from "../../databaseSchemas";
import { recordAdmissionAudit } from "./PostgresMessAdmissionAudit";
import { messAnnouncements, messInbox, messMeals } from "./schema";

/** Transactional PostgreSQL implementation of `MessIngestionRepositoryPort`. */
export class PostgresMessIngestionRepository implements MessIngestionRepositoryPort {
	constructor(private readonly db: Database) {}

	async recordOutcome(outcome: MessIngestionOutcome): Promise<void> {
		switch (outcome.kind) {
			case "accepted_menu": {
				await this.db.transaction(async (tx) => {
					await this.insertMeals(tx, outcome.messageId, outcome.meals);
					await recordAdmissionAudit(tx, {
						messageId: outcome.messageId,
						outcome: "accepted",
						terminalPhase: "gate",
						errorMessage: null,
						audit: outcome.audit,
					});
					await tx
						.update(messInbox)
						.set({ status: "completed", processedAt: new Date() })
						.where(and(eq(messInbox.id, outcome.messageId), eq(messInbox.status, "processing")));
				});
				return;
			}
			case "accepted_announcements": {
				await this.db.transaction(async (tx) => {
					await this.insertAnnouncements(tx, outcome.messageId, outcome.announcements);
					await recordAdmissionAudit(tx, {
						messageId: outcome.messageId,
						outcome: "accepted",
						terminalPhase: "gate",
						errorMessage: null,
						audit: outcome.audit,
					});
					await tx
						.update(messInbox)
						.set({ status: "completed", processedAt: new Date() })
						.where(and(eq(messInbox.id, outcome.messageId), eq(messInbox.status, "processing")));
				});
				return;
			}
			case "rejected": {
				await this.db.transaction(async (tx) => {
					await recordAdmissionAudit(tx, {
						messageId: outcome.messageId,
						outcome: "rejected",
						terminalPhase: "classify",
						errorMessage: outcome.reason,
						audit: outcome.audit,
					});
					await tx
						.update(messInbox)
						.set({ status: "completed", processedAt: new Date() })
						.where(eq(messInbox.id, outcome.messageId));
				});
				return;
			}
			case "failed": {
				await this.db.transaction(async (tx) => {
					await recordAdmissionAudit(tx, {
						messageId: outcome.messageId,
						outcome: "failed",
						terminalPhase: outcome.terminalPhase,
						errorMessage: outcome.errorReason,
						audit: outcome.audit,
					});
					await tx
						.update(messInbox)
						.set({ status: "failed", processedAt: new Date() })
						.where(eq(messInbox.id, outcome.messageId));
				});
				return;
			}
			case "retry": {
				await this.db
					.update(messInbox)
					.set({ status: "queued", attemptCount: outcome.attemptCount })
					.where(eq(messInbox.id, outcome.messageId));
				return;
			}
		}
	}

	private async insertMeals(
		tx: DatabaseTransaction,
		messageId: string,
		meals: readonly MessMeal[],
	): Promise<void> {
		await tx.delete(messMeals).where(eq(messMeals.messageId, messageId));
		const supersededAt = new Date();
		for (const meal of meals) {
			await tx
				.update(messMeals)
				.set({ status: "superseded", supersededBy: messageId, supersededAt })
				.where(
					and(
						eq(messMeals.mealDate, meal.mealDate),
						eq(messMeals.mealSlot, meal.mealSlot),
						eq(messMeals.vendor, meal.vendor),
						eq(messMeals.status, "active"),
					),
				);
		}
		if (meals.length > 0) {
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
	}

	private async insertAnnouncements(
		tx: DatabaseTransaction,
		messageId: string,
		announcements: readonly MessAnnouncement[],
	): Promise<void> {
		await tx.delete(messAnnouncements).where(eq(messAnnouncements.messageId, messageId));
		if (announcements.length > 0) {
			await tx.insert(messAnnouncements).values(
				announcements.map((item) => ({
					messageId,
					mealDate: item.mealDate,
					mealSlot: item.mealSlot ?? null,
					vendor: item.vendor ?? null,
					announcementType: item.announcementType,
					details: item.details,
				})),
			);
		}
	}
}
