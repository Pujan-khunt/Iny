import { and, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { MessMealEntity } from "../../../../core/entities/MessMealEntity";
import {
	MessMealRepositoryPort,
	ResolvedMealQuery,
} from "../../../../core/ports/MessMealRepositoryPort";
import { messInbox, messMeals } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;
type MessMealRow = typeof messMeals.$inferSelect;
type SlotCoord = Pick<MessMealRow, "mealDate" | "mealSlot" | "vendor">;
const active = eq(messMeals.status, "active");

export class PostgresMessMealAdapter implements MessMealRepositoryPort {
	constructor(private readonly db: PgDb) {}

	async rollbackRevokedMeals(targetMessageId: string, maxDepth = 5): Promise<number> {
		let count = 0;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		await (this.db as any).transaction(async (tx: any) => {
			const targetActive = and(eq(messMeals.messageId, targetMessageId), active);
			const revoked = (await tx
				.update(messMeals)
				.set({ status: "deleted", retiredAt: new Date() })
				.where(targetActive)
				.returning()) as MessMealRow[];

			for (const s of revoked) {
				if (await this.rollbackSlot(tx, s, targetMessageId, maxDepth)) count++;
			}
		});
		return count;
	}

	private async rollbackSlot(
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		tx: any,
		s: SlotCoord,
		targetId: string,
		maxDepth: number,
	): Promise<boolean> {
		let currId: string | null = targetId;
		let depth = 0;
		while (currId && depth < maxDepth) {
			depth++;
			const whereClause = and(
				eq(messMeals.mealDate, s.mealDate),
				eq(messMeals.mealSlot, s.mealSlot),
				eq(messMeals.vendor, s.vendor),
				eq(messMeals.supersededBy, currId),
			);
			const pred = (await tx.select().from(messMeals).where(whereClause).limit(1))[0] as
				MessMealRow | undefined;
			if (!pred) break;

			const inbox = (
				await tx.select().from(messInbox).where(eq(messInbox.id, pred.messageId)).limit(1)
			)[0] as { status: string } | undefined;
			if (inbox?.status !== "deleted") {
				await tx
					.update(messMeals)
					.set({ status: "active", retiredAt: null, supersededBy: null })
					.where(eq(messMeals.id, pred.id));
				return true;
			}
			currId = pred.messageId;
		}
		return false;
	}

	async getResolvedMeal(query: ResolvedMealQuery): Promise<MessMealEntity | null> {
		const conds = [eq(messMeals.mealDate, query.mealDate), active];
		const { mealSlot: slot, vendor } = query;
		if (slot) conds.push(eq(messMeals.mealSlot, slot as MessMealRow["mealSlot"]));
		if (vendor) conds.push(eq(messMeals.vendor, vendor as MessMealRow["vendor"]));
		const row = (
			await this.db
				.select()
				.from(messMeals)
				.where(and(...conds))
				.limit(1)
		)[0] as MessMealRow | undefined;
		return row ? this.mapToEntity(row) : null;
	}

	async getActiveMealsForDate(mealDate: string): Promise<MessMealEntity[]> {
		const targetActive = and(eq(messMeals.mealDate, mealDate), active);
		const rows = (await this.db.select().from(messMeals).where(targetActive)) as MessMealRow[];
		return rows.map((r) => this.mapToEntity(r));
	}

	private mapToEntity(row: MessMealRow): MessMealEntity {
		const toDate = (d: Date | string | null) => (d ? new Date(d) : null);
		return new MessMealEntity({
			id: Number(row.id),
			mealDate: row.mealDate,
			mealSlot: row.mealSlot,
			vendor: row.vendor,
			items: row.items,
			sourceMessageId: row.messageId,
			status: row.status,
			supersededBy: row.supersededBy,
			ingestedAt: toDate(row.ingestedAt) ?? new Date(),
			retiredAt: toDate(row.retiredAt),
		});
	}
}
