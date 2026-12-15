/**
 * PostgreSQL read repository implementing `MessRepositoryPort`.
 * Fetches active base menus, matching announcements (including unslotted and all-vendor rows),
 * and any peer slots referenced by meal swaps before resolving overlays in core.
 */

import { and, asc, eq, isNull, or, type SQL } from "drizzle-orm";
import {
	parseDishUpdatePayload,
	parseLocationSplitPayload,
	parseMealSwapPayload,
	parseTimingAdjustmentPayload,
} from "../../../../core/entities/MessAnnouncement";
import type { MessMeal, ResolvedMealInfo } from "../../../../core/entities/MessMeal";
import type { LoggerPort } from "../../../../core/ports/LoggerPort";
import type { GetMealQuery, MessRepositoryPort } from "../../../../core/ports/MessRepositoryPort";
import {
	resolveMealOverlays,
	toPeerSlotKey,
	type MessAnnouncementRecord,
} from "../../../../core/services/MessOverlayResolver";
import type { Database } from "../../databaseSchemas";
import { messAnnouncements, messMeals } from "./schema";

function mapMealRow(row: typeof messMeals.$inferSelect): MessMeal {
	return {
		mealDate: row.mealDate,
		mealSlot: row.mealSlot,
		vendor: row.vendor,
		items: row.items,
	};
}

function mapAnnouncementRow(row: typeof messAnnouncements.$inferSelect): MessAnnouncementRecord {
	const base = {
		id: row.id,
		mealDate: row.mealDate,
		mealSlot: row.mealSlot,
		vendor: row.vendor,
		ingestedAt: row.ingestedAt,
	};

	try {
		switch (row.announcementType) {
			case "location_split":
				return {
					...base,
					announcementType: "location_split",
					details: parseLocationSplitPayload(row.details),
				};
			case "timing_adjustment":
				return {
					...base,
					announcementType: "timing_adjustment",
					details: parseTimingAdjustmentPayload(row.details),
				};
			case "dish_update":
				return {
					...base,
					announcementType: "dish_update",
					details: parseDishUpdatePayload(row.details),
				};
			case "meal_swap":
				return {
					...base,
					announcementType: "meal_swap",
					details: parseMealSwapPayload(row.details),
				};
			default: {
				const unexpectedType: never = row.announcementType;
				throw new Error(`Unsupported announcement type: ${String(unexpectedType)}`);
			}
		}
	} catch (error) {
		throw new Error(
			`Invalid ${row.announcementType} JSONB payload on mess_announcements row ${row.id}`,
			{ cause: error },
		);
	}
}

/** PostgreSQL implementation of `MessRepositoryPort` over `mess_meals` and `mess_announcements`. */
export class PostgresMessRepository implements MessRepositoryPort {
	constructor(
		private readonly db: Database,
		private readonly logger: LoggerPort,
	) {}

	/** Fetches active menus, matching announcements, and swap peers, then resolves overlays. */
	async getResolvedMeal(query: GetMealQuery): Promise<ResolvedMealInfo> {
		const mealPredicates: (SQL | undefined)[] = [
			eq(messMeals.mealDate, query.mealDate),
			eq(messMeals.status, "active"),
		];
		if (query.mealSlot) {
			mealPredicates.push(eq(messMeals.mealSlot, query.mealSlot));
		}
		if (query.vendor) {
			mealPredicates.push(eq(messMeals.vendor, query.vendor));
		}

		const announcementPredicates: (SQL | undefined)[] = [
			eq(messAnnouncements.mealDate, query.mealDate),
		];
		if (query.mealSlot) {
			announcementPredicates.push(
				or(eq(messAnnouncements.mealSlot, query.mealSlot), isNull(messAnnouncements.mealSlot)),
			);
		}
		if (query.vendor) {
			announcementPredicates.push(
				or(eq(messAnnouncements.vendor, query.vendor), isNull(messAnnouncements.vendor)),
			);
		}

		const [mealRows, announcementRows] = await Promise.all([
			this.db
				.select()
				.from(messMeals)
				.where(and(...mealPredicates))
				.orderBy(asc(messMeals.mealSlot), asc(messMeals.vendor), asc(messMeals.id)),
			this.db
				.select()
				.from(messAnnouncements)
				.where(and(...announcementPredicates))
				.orderBy(asc(messAnnouncements.ingestedAt), asc(messAnnouncements.id)),
		]);

		const announcements = announcementRows.map(mapAnnouncementRow);
		const peerMealsBySlot = await this.fetchPeerSwapMeals(announcements, query);

		this.logger.debug("Resolved mess query from PostgreSQL", {
			mealDate: query.mealDate,
			mealSlot: query.mealSlot ?? null,
			vendor: query.vendor ?? null,
			baseMealsCount: mealRows.length,
			announcementsCount: announcements.length,
			peerSlotsFetched: peerMealsBySlot.size,
		});

		return resolveMealOverlays({
			mealDate: query.mealDate,
			mealSlot: query.mealSlot ?? null,
			vendor: query.vendor ?? null,
			baseMeals: mealRows.map(mapMealRow),
			announcements,
			peerMealsBySlot,
		});
	}

	private async fetchPeerSwapMeals(
		announcements: readonly MessAnnouncementRecord[],
		query: GetMealQuery,
	): Promise<Map<string, MessMeal[]>> {
		const peerMap = new Map<string, MessMeal[]>();
		const peerConditions: (SQL | undefined)[] = [];
		const seenKeys = new Set<string>();

		for (const announcement of announcements) {
			if (announcement.announcementType !== "meal_swap") {
				continue;
			}
			const { swappedWithDate, swappedWithSlot } = announcement.details;
			const key = toPeerSlotKey(swappedWithDate, swappedWithSlot);
			if (seenKeys.has(key)) {
				continue;
			}
			seenKeys.add(key);
			peerConditions.push(
				and(eq(messMeals.mealDate, swappedWithDate), eq(messMeals.mealSlot, swappedWithSlot)),
			);
		}

		if (peerConditions.length === 0) {
			return peerMap;
		}

		const peerPredicates: (SQL | undefined)[] = [
			eq(messMeals.status, "active"),
			or(...peerConditions),
		];
		if (query.vendor) {
			peerPredicates.push(eq(messMeals.vendor, query.vendor));
		}

		const peerRows = await this.db
			.select()
			.from(messMeals)
			.where(and(...peerPredicates))
			.orderBy(asc(messMeals.mealDate), asc(messMeals.mealSlot), asc(messMeals.vendor));

		for (const row of peerRows) {
			const mapped = mapMealRow(row);
			const key = toPeerSlotKey(mapped.mealDate, mapped.mealSlot);
			const bucket = peerMap.get(key);
			if (bucket) {
				bucket.push(mapped);
			} else {
				peerMap.set(key, [mapped]);
			}
		}

		return peerMap;
	}
}
