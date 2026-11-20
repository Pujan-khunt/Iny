import { and, eq, isNull } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import {
	AnnouncementDetails,
	MessAnnouncementEntity,
	MessAnnouncementType,
} from "../../../../core/entities/MessAnnouncementEntity";
import type { MealSlot, MessVendor } from "../../../../core/entities/MessMealEntity";
import { MessAnnouncementRepositoryPort } from "../../../../core/ports/MessAnnouncementRepositoryPort";
import { messAnnouncements } from "./schema";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;
type MessAnnouncementRow = typeof messAnnouncements.$inferSelect;

export class PostgresMessAnnouncementAdapter implements MessAnnouncementRepositoryPort {
	constructor(private readonly db: PgDb) {}

	async getActiveAnnouncementsForDate(mealDate: string): Promise<MessAnnouncementEntity[]> {
		const targetActive = and(
			eq(messAnnouncements.mealDate, mealDate),
			isNull(messAnnouncements.deletedAt),
		);
		const rows = (await this.db
			.select()
			.from(messAnnouncements)
			.where(targetActive)) as MessAnnouncementRow[];
		return rows.map((r) => this.mapToEntity(r));
	}

	async softDeleteByMessageId(messageId: string): Promise<number> {
		const targetActive = and(
			eq(messAnnouncements.messageId, messageId),
			isNull(messAnnouncements.deletedAt),
		);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const res = (await (this.db as any)
			.update(messAnnouncements)
			.set({ deletedAt: new Date() })
			.where(targetActive)
			.returning({ id: messAnnouncements.id })) as { id: number }[];
		return res.length;
	}

	async getAnnouncementByMessageId(messageId: string): Promise<MessAnnouncementEntity[]> {
		const rows = (await this.db
			.select()
			.from(messAnnouncements)
			.where(eq(messAnnouncements.messageId, messageId))) as MessAnnouncementRow[];
		return rows.map((r) => this.mapToEntity(r));
	}

	private mapToEntity(row: MessAnnouncementRow): MessAnnouncementEntity {
		const toDate = (d: Date | string | null) => (d ? new Date(d) : null);
		return new MessAnnouncementEntity({
			id: Number(row.id),
			announcementType: row.announcementType as MessAnnouncementType,
			mealDate: row.mealDate,
			mealSlot: row.mealSlot as MealSlot,
			vendor: (row.vendor as MessVendor) ?? null,
			details: row.details as AnnouncementDetails,
			sourceMessageId: row.messageId,
			isActive: row.deletedAt === null,
			ingestedAt: toDate(row.ingestedAt) ?? new Date(),
			deletedAt: toDate(row.deletedAt),
		});
	}
}
