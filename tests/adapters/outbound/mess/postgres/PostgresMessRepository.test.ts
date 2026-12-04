/**
 * Integration tests for PostgresMessRepository against real PostgreSQL 16 (iny_test).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AnnouncementDetails,
	MessAnnouncementType,
} from "../../../../../src/core/entities/MessAnnouncementEntity";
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
		details: AnnouncementDetails;
		ingestedAt: Date;
	}): Promise<number> {
		const messageId = await seedInboxMessage(params.ingestedAt);
		const [row] = await db
			.insert(messAnnouncements)
			.values({
				messageId,
				mealDate: params.mealDate,
				mealSlot: params.mealSlot,
				vendor: params.vendor,
				announcementType: params.announcementType,
				details: params.details,
				ingestedAt: params.ingestedAt,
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

	it("ignores superseded meal rows and returns only active menus", async () => {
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
		const activeId = await seedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			items: ["Paneer Kadai", "Jeera Rice", "Roti"],
			status: "active",
			ingestedAt: supersededAt,
			messageId: supersedingMessageId,
		});

		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});

		expect(res.meals).toHaveLength(1);
		expect(res.meals[0]?.id).toBe(activeId);
		expect(res.meals[0]?.items).toEqual(["Paneer Kadai", "Jeera Rice", "Roti"]);
	});

	it("fetches unslotted and all-vendor announcements alongside slot/vendor matches", async () => {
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
		expect(breakfastRes.mealChanges).toHaveLength(2);
		expect(breakfastRes.timingExtensions).toHaveLength(0);

		const lunchRes = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "tcb",
		});
		// Unslotted Idli -> Medu Vada should be ignored on lunch since lunch menu has no Idli
		expect(lunchRes.meals[0]?.items).toEqual(["Chole", "Bhature", "Rice", "Onam Payasam"]);
		expect(lunchRes.mealChanges).toHaveLength(1);
		expect(lunchRes.mealChanges[0]?.affectedItem).toBe("Onam Payasam");
		expect(lunchRes.mealChanges[0]?.targetVendor).toBeNull();
		expect(lunchRes.timingExtensions[0]?.extendedTimings).toBe("12:15 PM - 2:45 PM (Onam Sadya)");
	});

	it("resolves cross-date meal_swap when peer loaded and omits stale items when peer missing (2A)", async () => {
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
			items: ["Thursday Paneer", "Thursday Naan"],
		});

		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "meal_swap",
			details: { peerDate: "2026-10-29", peerSlot: "dinner", reason: "Chhath Puja" },
			ingestedAt: new Date("2026-10-28T08:00:00Z"),
		});

		const loadedSwap = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
		});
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
			details: { peerDate: "2026-11-05", peerSlot: "lunch", reason: "Future festival" },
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

	it("chronologically merges multiple location_split announcements (Option 4B)", async () => {
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "location_split",
			details: { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null },
			ingestedAt: new Date("2026-10-28T05:00:00Z"),
		});
		await seedAnnouncement({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			announcementType: "location_split",
			details: { hostelBatches: [], collegeBatches: ["BBA 2025"], note: "Exam block" },
			ingestedAt: new Date("2026-10-28T06:00:00Z"),
		});

		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
		});

		expect(res.locationDetail).not.toBeNull();
		expect(res.locationDetail?.hostelBatches).toEqual(["ALL_OTHER_BATCHES"]);
		expect(res.locationDetail?.collegeBatches).toEqual(["BBA 2025"]);
		expect(res.locationDetail?.note).toBe("Exam block");
	});

	it("returns all active slots for full-day vendor query with overlays applied", async () => {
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
			announcementType: "dish_update",
			details: { changeType: "replacement", originalItem: "Rajma", newItem: "Chole" },
			ingestedAt: new Date("2026-10-28T07:00:00Z"),
		});

		const res = await repository.getResolvedMeal({
			mealDate: "2026-10-28",
			vendor: "cheftalk_regular",
		});

		expect(res.mealSlot).toBeNull();
		expect(res.meals.map((m) => m.mealSlot)).toEqual(["breakfast", "lunch", "dinner"]);
		expect(res.meals.find((m) => m.mealSlot === "lunch")?.items).toEqual(["Chole", "Rice"]);
		expect(res.mealChanges).toHaveLength(1);
		expect(res.mealChanges[0]?.affectedItem).toBe("Chole");
	});
});
