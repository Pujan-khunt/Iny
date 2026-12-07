/**
 * PostgreSQL and Drizzle adapter implementing `MessAdmissionCommitterPort`.
 * Atomically persists admitted menus (superseding conflicting active slots), operational
 * announcements, LLM audit trails, and `mess_inbox` job status transitions.
 */

import { and, eq } from "drizzle-orm";
import type { PipelineContext } from "../../../../core/services/PipelineContext";
import type { MessAdmissionCommitterPort } from "../../../../core/ports/MessAdmissionCommitterPort";
import type { Database, DatabaseTransaction } from "../../databaseSchemas";
import { recordAdmissionAudit, type TerminalPhase } from "./PostgresMessAdmissionAudit";
import { messAnnouncements, messInbox, messMeals } from "./schema";

/** Transactional PostgreSQL implementation of `MessAdmissionCommitterPort`. */
export class PostgresMessAdmissionCommitterAdapter implements MessAdmissionCommitterPort {
	constructor(private readonly db: Database) {}

	async commitAdmission(ctx: PipelineContext): Promise<void> {
		const id = ctx.job.id;
		await this.db.transaction(async (tx) => {
			if (ctx.classification === "menu") await this.commitMenu(tx, ctx, id);
			if (ctx.classification === "announcement") await this.commitAnnouncements(tx, ctx, id);
			await recordAdmissionAudit(tx, ctx, id, "accepted", "gate", null);
			await tx
				.update(messInbox)
				.set({ status: "completed", processedAt: new Date() })
				.where(and(eq(messInbox.id, id), eq(messInbox.status, "processing")));
		});
	}

	async commitRejection(ctx: PipelineContext, reason: string): Promise<void> {
		const id = ctx.job.id;
		await this.db.transaction(async (tx) => {
			await recordAdmissionAudit(tx, ctx, id, "rejected", "classify", reason);
			await tx
				.update(messInbox)
				.set({ status: "completed", processedAt: new Date() })
				.where(eq(messInbox.id, id));
		});
	}

	async commitTerminalFailure(ctx: PipelineContext, errorReason: string): Promise<void> {
		const id = ctx.job.id;
		const phase: TerminalPhase = ctx.verificationStatus === "unfixable" ? "verify" : "gate";
		await this.db.transaction(async (tx) => {
			await recordAdmissionAudit(tx, ctx, id, "failed", phase, errorReason);
			await tx
				.update(messInbox)
				.set({ status: "failed", processedAt: new Date() })
				.where(eq(messInbox.id, id));
		});
	}

	async retryJob(ctx: PipelineContext): Promise<void> {
		await this.db
			.update(messInbox)
			.set({ status: "queued", attemptCount: ctx.job.attemptCount })
			.where(eq(messInbox.id, ctx.job.id));
	}

	private async commitMenu(
		tx: DatabaseTransaction,
		ctx: PipelineContext,
		id: string,
	): Promise<void> {
		if (!ctx.extractedMenu) return;
		await tx.delete(messMeals).where(eq(messMeals.messageId, id));
		const { vendor, slots } = ctx.extractedMenu;
		const supersededAt = new Date();
		for (const s of slots) {
			await tx
				.update(messMeals)
				.set({ status: "superseded", supersededBy: id, supersededAt })
				.where(
					and(
						eq(messMeals.mealDate, s.mealDate),
						eq(messMeals.mealSlot, s.mealSlot),
						eq(messMeals.vendor, vendor),
						eq(messMeals.status, "active"),
					),
				);
		}
		if (slots.length > 0) {
			await tx.insert(messMeals).values(
				slots.map((s) => ({
					messageId: id,
					mealDate: s.mealDate,
					mealSlot: s.mealSlot,
					vendor,
					items: s.items,
					status: "active" as const,
				})),
			);
		}
	}

	private async commitAnnouncements(
		tx: DatabaseTransaction,
		ctx: PipelineContext,
		id: string,
	): Promise<void> {
		if (!ctx.extractedAnnouncements) return;
		await tx.delete(messAnnouncements).where(eq(messAnnouncements.messageId, id));
		const list = ctx.extractedAnnouncements.announcements;
		if (list.length > 0) {
			await tx.insert(messAnnouncements).values(
				list.map((a) => ({
					messageId: id,
					mealDate: a.mealDate,
					mealSlot: a.mealSlot ?? null,
					vendor: a.vendor ?? null,
					announcementType: a.announcementType,
					details: a.details,
				})),
			);
		}
	}
}
