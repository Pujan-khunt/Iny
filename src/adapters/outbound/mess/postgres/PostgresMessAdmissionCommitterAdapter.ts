import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type { MealSlot } from "../../../../core/entities/MessMealEntity";
import type { PipelineContext } from "../../../../core/entities/PipelineContext";
import type { MessAdmissionCommitterPort } from "../../../../core/ports/MessAdmissionCommitterPort";
import { recordAdmissionAudit, type TerminalPhase } from "./PostgresMessAdmissionAudit";
import { messAnnouncements, messInbox, messMeals } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;
const idOf = (ctx: PipelineContext) => String(ctx.job.messageId || ctx.job.id);

export class PostgresMessAdmissionCommitterAdapter implements MessAdmissionCommitterPort {
	constructor(private readonly db: PgDb) {}

	async commitAdmission(ctx: PipelineContext): Promise<void> {
		const id = idOf(ctx);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (this.db as any).transaction(async (tx: any) => {
			if (ctx.classification === "menu") await this.commitMenu(tx, ctx, id);
			if (ctx.classification === "announcement") await this.commitAnnouncements(tx, ctx, id);
			await recordAdmissionAudit(tx, ctx, id, "accepted", "gate", null);
			const activeMatch = and(eq(messInbox.id, id), eq(messInbox.status, "processing"));
			await tx
				.update(messInbox)
				.set({ status: "completed", processedAt: new Date() })
				.where(activeMatch);
		});
	}

	async commitRejection(ctx: PipelineContext, reason: string): Promise<void> {
		const id = idOf(ctx);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (this.db as any).transaction(async (tx: any) => {
			await recordAdmissionAudit(tx, ctx, id, "rejected", "classify", reason);
			await tx
				.update(messInbox)
				.set({ status: "completed", processedAt: new Date() })
				.where(eq(messInbox.id, id));
		});
	}

	async commitTerminalFailure(ctx: PipelineContext, errorReason: string): Promise<void> {
		const id = idOf(ctx);
		const phase: TerminalPhase = ctx.isUnfixable() ? "verify" : "gate";
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (this.db as any).transaction(async (tx: any) => {
			await recordAdmissionAudit(tx, ctx, id, "failed", phase, errorReason);
			await tx
				.update(messInbox)
				.set({ status: "failed", processedAt: new Date() })
				.where(eq(messInbox.id, id));
		});
	}

	async retryJob(ctx: PipelineContext): Promise<void> {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (this.db as any)
			.update(messInbox)
			.set({ status: "queued", attemptCount: ctx.job.attemptCount })
			.where(eq(messInbox.id, idOf(ctx)));
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private async commitMenu(tx: any, ctx: PipelineContext, id: string): Promise<void> {
		if (!ctx.extractedMenu) return;
		await tx.delete(messMeals).where(eq(messMeals.messageId, id));
		const { vendor, slots } = ctx.extractedMenu;
		for (const s of slots) {
			const match = and(
				eq(messMeals.mealDate, s.mealDate),
				eq(messMeals.mealSlot, s.mealSlot),
				eq(messMeals.vendor, vendor),
				eq(messMeals.status, "active"),
			);
			const supersede = { status: "superseded", supersededBy: id, retiredAt: new Date() };
			await tx.update(messMeals).set(supersede).where(match);
		}
		if (slots.length > 0) {
			const rows = slots.map((s) => ({
				messageId: id,
				mealDate: s.mealDate,
				mealSlot: s.mealSlot,
				vendor,
				items: s.items,
				status: "active" as const,
			}));
			await tx.insert(messMeals).values(rows);
		}
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private async commitAnnouncements(tx: any, ctx: PipelineContext, id: string): Promise<void> {
		if (!ctx.extractedAnnouncements) return;
		await tx.delete(messAnnouncements).where(eq(messAnnouncements.messageId, id));
		const list = ctx.extractedAnnouncements.announcements;
		if (list.length > 0) {
			const rows = list.map((a) => ({
				messageId: id,
				mealDate: a.mealDate,
				mealSlot: (a.mealSlot ?? "lunch") as MealSlot,
				vendor: a.vendor ?? null,
				announcementType: a.announcementType,
				details: a.details,
			}));
			await tx.insert(messAnnouncements).values(rows);
		}
	}
}
