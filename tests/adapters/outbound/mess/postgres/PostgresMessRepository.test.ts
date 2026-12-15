/**
 * Integration tests for `PostgresMessRepository` against real PostgreSQL 16 (`iny_test`).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	MessAnnouncementPayload,
	MessAnnouncementType,
} from "../../../../../src/core/entities/MessAnnouncement";
import type { MealSlot, Vendor } from "../../../../../src/core/entities/MessMeal";
import type { LoggerPort } from "../../../../../src/core/ports/LoggerPort";
import { PostgresMessRepository } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessRepository";
import {
	messAnnouncements,
	messInbox,
	messMeals,
} from "../../../../../src/adapters/outbound/mess/postgres/schema";
import { createPostgresTestDb } from "../../../../helpers/postgresTestDb";

describe("PostgresMessRepository", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const mockLogger: LoggerPort = {
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		fatal: vi.fn(),
		child: () => mockLogger,
	};
	const repository = new PostgresMessRepository(db, mockLogger);

	let messageSeq = 0;

	async function seedInboxMessage(sentAt: Date): Promise<string> {
		messageSeq += 1;
		const id = `msg-test-${messageSeq}`;
		await db.insert(messInbox).values({
			id,
			sender: "admin@s.whatsapp.net",
			sentAt,
			status: "completed",
			attemptCount: 1,
			messageType: "text",
			textBody: `Message ${id}`,
		});
		return id;
	}

	async function seedMeal(params: {
		mealDate: string;
		mealSlot: MealSlot;
		vendor: Vendor;
		items: string[];
		status?: "active" | "superseded";
		ingestedAt?: Date;
		supersededAt?: Date;
		supersededBy?: string;
		messageId?: string;
	}): Promise<number> {
		const ingestedAt = params.ingestedAt ?? new Date("2026-10-28T06:00:00Z");
		const messageId = params.messageId ?? (await seedInboxMessage(ingestedAt));
		const [row] = await db
			.insert(messMeals)
			.values({
				messageId,
				mealDate: params.mealDate,
				mealSlot: params.mealSlot,
				vendor: params.vendor,
				items: params.items,
				status: params.status ?? "active",
				ingestedAt,
				supersededAt: params.supersededAt ?? null,
				supersededBy: params.supersededBy ?? null,
			})
			.returning({ id: messMeals.id });
		return row!.id;
	}

	async function seedAnnouncement(params: {
		mealDate: string;
		mealSlot: MealSlot | null;
		vendor: Vendor | null;
		announcementType: MessAnnouncementType;
		details: MessAnnouncementPayload | Record<string, unknown>;
		ingestedAt?: Date;
	}): Promise<number> {
		const ingestedAt = params.ingestedAt ?? new Date("2026-10-28T07:00:00Z");
		const messageId = await seedInboxMessage(ingestedAt);
		const [row] = await db
			.insert(messAnnouncements)
			.values({
				messageId,
				mealDate: params.mealDate,
				mealSlot: params.mealSlot,
				vendor: params.vendor,
				announcementType: params.announcementType,
				details: params.details,
				ingestedAt,
			})
			.returning({ id: messAnnouncements.id });
		return row!.id;
	}

	beforeEach(async () => {
		messageSeq = 0;
		await sqlClient`TRUNCATE TABLE mess_inbox RESTART IDENTITY CASCADE`;
	});

	afterAll(async () => {
		await close();
	});

	it("returns empty resolved info when no base meals or announcements exist", async () => {
		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});

		expect(res).toEqual({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			meals: [],
			locationDetail: null,
			timingExtensions: [],
			mealChanges: [],
		});
	});

	it("filters by active status, slot, and vendor while ignoring superseded rows and other vendors", async () => {
		const supersededAt = new Date("2026-10-28T05:00:00Z");
		const supersedingMessageId = await seedInboxMessage(supersededAt);
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Old Rajma", "Old Rice"],
			status: "superseded",
			ingestedAt: new Date("2026-10-28T04:00:00Z"),
			supersededAt,
			supersededBy: supersedingMessageId,
		});
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Paneer Kadai", "Jeera Rice", "Roti"],
			status: "active",
			ingestedAt: supersededAt,
			messageId: supersedingMessageId,
		});
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "tcb",
			items: ["TCB Dal"],
		});

		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});

		expect(res.meals).toHaveLength(1);
		expect(res.meals[0]?.vendor).toBe("cheftalk_regular");
		expect(res.meals[0]?.items).toEqual(["Paneer Kadai", "Jeera Rice", "Roti"]);
	});

	it("fetches null-wildcard announcements alongside exact slot/vendor matches and excludes mismatched scopes", async () => {
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: "tcb",
			items: ["Idli", "Sambar", "Chutney"],
		});
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "tcb",
			items: ["Chole", "Bhature", "Rice"],
		});

		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: null,
			vendor: "tcb",
			announcementType: "dish_update",
			details: { changeType: "replacement", originalItem: "Idli", newItem: "Medu Vada" },
			ingestedAt: new Date("2026-10-28T07:00:00Z"),
		});
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: null,
			vendor: null,
			announcementType: "dish_update",
			details: { changeType: "addition", addedItem: "Onam Payasam" },
			ingestedAt: new Date("2026-10-28T07:05:00Z"),
		});
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "timing_adjustment",
			details: { opensAt: "12:15", closesAt: "14:45", reason: "Onam Sadya" },
			ingestedAt: new Date("2026-10-28T07:10:00Z"),
		});
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			announcementType: "dish_update",
			details: { changeType: "addition", addedItem: "Other Vendor Sweet" },
			ingestedAt: new Date("2026-10-28T07:15:00Z"),
		});

		const breakfastRes = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: "tcb",
		});
		expect(breakfastRes.meals[0]?.items).toEqual([
			"Medu Vada",
			"Sambar",
			"Chutney",
			"Onam Payasam",
		]);
		expect(breakfastRes.timingExtensions).toHaveLength(0);

		const lunchRes = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "tcb",
		});
		expect(lunchRes.meals[0]?.items).toEqual(["Chole", "Bhature", "Rice", "Onam Payasam"]);
		expect(lunchRes.mealChanges).toHaveLength(1);
		expect(lunchRes.mealChanges[0]?.affectedItem).toBe("Onam Payasam");
		expect(lunchRes.timingExtensions[0]?.extendedTimings).toBe("12:15 PM - 2:45 PM (Onam Sadya)");
	});

	it("loads active cross-date peer swap meals scoped by vendor and drops stale items when peer is missing", async () => {
		const supersededAt = new Date("2026-10-28T05:00:00Z");
		const supersedingId = await seedInboxMessage(supersededAt);
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Wednesday Old Dal", "Wednesday Rice"],
		});
		await seedMeal({
			mealDate: "2026-10-29",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			items: ["Superseded Thursday"],
			status: "superseded",
			supersededAt,
			supersededBy: supersedingId,
		});
		await seedMeal({
			mealDate: "2026-10-29",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			items: ["Thursday Paneer", "Thursday Naan"],
			messageId: supersedingId,
		});
		await seedMeal({
			mealDate: "2026-10-29",
			mealSlot: "dinner",
			vendor: "tcb",
			items: ["TCB Thursday"],
		});

		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "meal_swap",
			details: { swappedWithDate: "2026-10-29", swappedWithSlot: "dinner", reason: "Chhath Puja" },
			ingestedAt: new Date("2026-10-28T08:00:00Z"),
		});
		// Duplicate swap target exercises peer-key deduplication in fetchPeerSwapMeals.
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			announcementType: "meal_swap",
			details: { swappedWithDate: "2026-10-29", swappedWithSlot: "dinner", reason: "Confirmed" },
			ingestedAt: new Date("2026-10-28T08:05:00Z"),
		});

		const loadedSwap = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});
		expect(loadedSwap.meals).toHaveLength(1);
		expect(loadedSwap.meals[0]?.items).toEqual(["Thursday Paneer", "Thursday Naan"]);
		expect(loadedSwap.mealChanges[0]?.changeType).toBe("meal_swap");

		await seedMeal({
			mealDate: "2026-10-30",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			items: ["Stale Pre-Swap Curry"],
		});
		await seedAnnouncement({
			mealDate: "2026-10-30",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			announcementType: "meal_swap",
			details: {
				swappedWithDate: "2026-11-05",
				swappedWithSlot: "lunch",
				reason: "Future festival",
			},
			ingestedAt: new Date("2026-10-30T08:00:00Z"),
		});

		const missingPeerSwap = await repository.getResolvedMeal({
			mealDate: "2026-10-30",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
		});
		expect(missingPeerSwap.meals).toEqual([]);
		expect(missingPeerSwap.mealChanges).toHaveLength(1);
		expect(missingPeerSwap.mealChanges[0]?.changeType).toBe("meal_swap");
	});

	it("returns full-day slots in enum order (breakfast, lunch, dinner) with overlays applied", async () => {
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			items: ["Paneer Butter Masala", "Naan"],
		});
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: "cheftalk_regular",
			items: ["Poha", "Tea"],
		});
		await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Rajma", "Rice"],
		});
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			announcementType: "location_split",
			details: { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: "Main hall" },
		});

		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			vendor: "cheftalk_regular",
		});

		expect(res.mealSlot).toBeNull();
		expect(res.meals.map((m) => m.mealSlot)).toEqual(["breakfast", "lunch", "dinner"]);
		expect(res.locationDetail?.note).toBe("Main hall");
	});

	it("rejects invalid JSONB announcement payloads with row ID and type context", async () => {
		const rowId = await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "dish_update",
			details: { unexpected: true },
		});

		await expect(
			repository.getResolvedMeal({ mealDate: "2026-10-28", mealSlot: "lunch" }),
		).rejects.toThrow(new RegExp(`dish_update.*${rowId}`));
	});
});
