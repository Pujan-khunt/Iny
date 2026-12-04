/**
 * Unit tests for the pure MessOverlayResolver domain service.
 */
import { describe, expect, it } from "vitest";
import type { MealSlot, MessMeal, Vendor } from "../../../src/core/entities/MessMeal";
import type {
	AnnouncementDetails,
	MessAnnouncementType,
} from "../../../src/core/entities/MessAnnouncementEntity";
import {
	findMatchingDishIndex,
	formatTimingAdjustment,
	mergeLocationSplits,
	resolveMealOverlays,
	toPeerSlotKey,
	type MessAnnouncementRecord,
} from "../../../src/core/services/MessOverlayResolver";

const BASE_TIME = new Date("2026-10-28T06:00:00Z");

function makeMeal(overrides: Partial<MessMeal> = {}): MessMeal {
	return {
		id: 1,
		mealDate: "2026-10-28",
		mealSlot: "lunch",
		vendor: "cheftalk_regular",
		items: ["Steamed Rice", "Dal Fry", "Aloo Jeera", "Roti"],
		sourceMessageId: "msg-menu-1",
		ingestedAt: BASE_TIME,
		...overrides,
	};
}

function makeAnnouncement(
	id: number,
	announcementType: MessAnnouncementType,
	details: AnnouncementDetails,
	overrides: Partial<MessAnnouncementRecord> = {},
): MessAnnouncementRecord {
	return {
		id,
		messageId: `msg-ann-${id}`,
		mealDate: "2026-10-28",
		mealSlot: "lunch",
		vendor: "cheftalk_regular",
		announcementType,
		details,
		ingestedAt: new Date(BASE_TIME.getTime() + id * 60_000),
		...overrides,
	};
}

describe("findMatchingDishIndex", () => {
	const menu = ["Steamed Rice", "Dal Fry", "Paneer Butter Masala", "Masala Dosa"];

	it.each([
		{ label: "exact case-insensitive match", target: "dal fry", expected: 1 },
		{ label: "punctuation-normalized match", target: "Steamed-Rice!", expected: 0 },
		{ label: "substring >= 4 chars", target: "Dosa", expected: 3 },
		{ label: "reordered tokens >= 0.65 Jaccard", target: "Butter Paneer Masala", expected: 2 },
		{ label: "rejects short < 4 char substring false positive", target: "fry", expected: -1 },
		{ label: "rejects unrelated dish", target: "Gulab Jamun", expected: -1 },
	])("$label -> index $expected", ({ target, expected }) => {
		expect(findMatchingDishIndex(menu, target)).toBe(expected);
	});

	it.each([
		{
			label: "Hindi transliteration drift (Gobhi vs Gobi)",
			items: ["Aloo Gobi Capsicum", "Dal Tadka"],
			target: "Aloo Gobhi Capsicum",
			expected: 0,
		},
		{
			label: "aspiration/spelling variant (Bhature vs Bathura)",
			items: ["Chole Bathura", "Pickle"],
			target: "Chole Bhature",
			expected: 0,
		},
		{
			label: "token reorder + mutter/matar canonicalization",
			items: ["Malai Methi Mutter", "Roti"],
			target: "Methi Malai Matar",
			expected: 0,
		},
		{
			label: "portion suffix stripped (2 Ps)",
			items: ["Mendu Vada 2 Ps", "Sambar"],
			target: "Medu Vada",
			expected: 0,
		},
		{
			label: "parenthesized portion suffix stripped (( 2 PCS ))",
			items: ["Mendu Vada ( 2 PCS )", "Chutney"],
			target: "Medu Vada",
			expected: 0,
		},
		{
			label: "aspiration variant (Chapati vs Chapathi)",
			items: ["Chapathi", "Rice"],
			target: "Chapati",
			expected: 0,
		},
		{
			label: "portion suffix stripped (- 1 serving)",
			items: ["Carrot Halwa- 1 serving", "Milk"],
			target: "Carrot Halwa",
			expected: 0,
		},
		{
			label: "single-char OCR/typo on len >= 5 token (Loriya vs Lobiya)",
			items: ["Loriya Masala", "Jeera Rice"],
			target: "Lobiya Masala",
			expected: 0,
		},
		{
			label: "false-positive guard: 4-char Curd does not match Veg Curry",
			items: ["Veg Curry", "Steamed Rice"],
			target: "Curd",
			expected: -1,
		},
	])("$label -> index $expected", ({ items, target, expected }) => {
		expect(findMatchingDishIndex(items, target)).toBe(expected);
	});
});

describe("formatTimingAdjustment", () => {
	it.each([
		{
			input: { opensAt: "07:30", closesAt: "10:15", reason: "Sunday brunch" },
			expected: "7:30 AM - 10:15 AM (Sunday brunch)",
		},
		{
			input: { opensAt: "12:00", closesAt: "15:00", reason: null },
			expected: "12:00 PM - 3:00 PM",
		},
		{
			input: { opensAt: null, closesAt: "22:30", reason: "Exam night" },
			expected: "Open until 10:30 PM (Exam night)",
		},
		{
			input: { opensAt: "00:30", closesAt: null, reason: null },
			expected: "Opens at 12:30 AM",
		},
		{
			input: { opensAt: null, closesAt: null, reason: "Delayed due to rain" },
			expected: "Delayed due to rain",
		},
	])("formats $input -> $expected", ({ input, expected }) => {
		expect(formatTimingAdjustment(input)).toBe(expected);
	});
});

describe("mergeLocationSplits (Option 4B)", () => {
	it("demotes ALL_BATCHES to ALL_OTHER_BATCHES on partial peer override and merges concrete batches", () => {
		const merged = mergeLocationSplits([
			makeAnnouncement(1, "location_split", {
				hostelBatches: ["ALL_BATCHES"],
				collegeBatches: [],
				note: null,
			}),
			makeAnnouncement(2, "location_split", {
				hostelBatches: [],
				collegeBatches: ["BBA 2025"],
				note: "Lab session",
			}),
			makeAnnouncement(3, "location_split", {
				hostelBatches: [],
				collegeBatches: ["MBA 2024", "BBA 2025"],
				note: null,
			}),
		]);

		expect(merged).not.toBeNull();
		expect(merged?.hostelBatches).toEqual(["ALL_OTHER_BATCHES"]);
		expect(merged?.collegeBatches).toEqual(["BBA 2025", "MBA 2024"]);
		expect(merged?.note).toBe("Lab session");
		expect(merged?.id).toBe(3);
	});

	it("resets prior state cleanly on a full split and cancels split on partial ALL_BATCHES override", () => {
		const resetMerged = mergeLocationSplits([
			makeAnnouncement(1, "location_split", {
				hostelBatches: ["ALL_BATCHES"],
				collegeBatches: [],
				note: "Old note",
			}),
			makeAnnouncement(2, "location_split", {
				hostelBatches: ["B.Tech 2025"],
				collegeBatches: ["MBA 2024"],
				note: "Fresh split",
			}),
			makeAnnouncement(3, "location_split", {
				hostelBatches: ["ALL_BATCHES"],
				collegeBatches: [],
				note: null,
			}),
		]);

		expect(resetMerged?.hostelBatches).toEqual(["ALL_BATCHES"]);
		expect(resetMerged?.collegeBatches).toEqual([]);
		expect(resetMerged?.note).toBeNull();
	});
});

describe("resolveMealOverlays", () => {
	it("replaces dish with transliteration drift (Aloo Gobhi Capsicum -> Aloo Gobi Capsicum)", () => {
		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [
				makeMeal({
					mealSlot: "dinner",
					items: ["Aloo Gobi Capsicum", "Dal Tadka", "Chapathi"],
				}),
			],
			announcements: [
				makeAnnouncement(
					10,
					"dish_update",
					{
						changeType: "replacement",
						originalItem: "Aloo Gobhi Capsicum",
						newItem: "Paneer Butter Masala",
					},
					{ mealSlot: "dinner" },
				),
			],
		});

		expect(result.meals[0]?.items).toEqual(["Paneer Butter Masala", "Dal Tadka", "Chapathi"]);
		expect(result.mealChanges).toHaveLength(1);
		expect(result.mealChanges[0]?.affectedItem).toBe("Paneer Butter Masala");
	});

	it("applies replacement, cancellation, addition, and full_replacement onto items while keeping banners", () => {
		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal()],
			announcements: [
				makeAnnouncement(1, "dish_update", {
					changeType: "replacement",
					originalItem: "Aloo Jeera",
					newItem: "Paneer Tikka",
				}),
				makeAnnouncement(2, "dish_update", {
					changeType: "cancellation",
					cancelledItem: "Dal Fry",
				}),
				makeAnnouncement(3, "dish_update", {
					changeType: "addition",
					addedItem: "Gulab Jamun",
				}),
				// Duplicate addition should not duplicate item in meal.items
				makeAnnouncement(4, "dish_update", {
					changeType: "addition",
					addedItem: "gulab jamun",
				}),
			],
		});

		expect(result.meals[0]?.items).toEqual(["Steamed Rice", "Paneer Tikka", "Roti", "Gulab Jamun"]);
		expect(result.mealChanges).toHaveLength(4);
		expect(result.mealChanges[0]?.changeType).toBe("replacement");
		expect(result.mealChanges[1]?.changeType).toBe("cancellation");
		expect(result.mealChanges[2]?.changeType).toBe("addition");

		const fullReplaced = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal()],
			announcements: [
				makeAnnouncement(10, "dish_update", {
					changeType: "full_replacement",
					items: ["Veg Biryani", "Raita", "Papad"],
				}),
			],
		});

		expect(fullReplaced.meals[0]?.items).toEqual(["Veg Biryani", "Raita", "Papad"]);
		expect(fullReplaced.mealChanges[0]?.changeType).toBe("full_replacement");
	});

	it("resolves meal_swap from peer slot and applies subsequent dish_update overlays", () => {
		const peerMeal = makeMeal({
			id: 99,
			mealDate: "2026-10-29",
			mealSlot: "dinner",
			items: ["Chapati", "Chole", "Jeera Rice"],
		});
		const peerMap = new Map<string, readonly MessMeal[]>([
			[toPeerSlotKey("2026-10-29", "dinner"), [peerMeal]],
		]);

		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal()],
			announcements: [
				makeAnnouncement(
					1,
					"meal_swap",
					{ peerDate: "2026-10-29", peerSlot: "dinner", reason: "Chhath Puja" },
					{ vendor: null },
				),
				makeAnnouncement(2, "dish_update", {
					changeType: "addition",
					addedItem: "Kheer",
				}),
			],
			peerMealsBySlot: peerMap,
		});

		expect(result.meals).toHaveLength(1);
		expect(result.meals[0]?.items).toEqual(["Chapati", "Chole", "Jeera Rice", "Kheer"]);
		expect(result.mealChanges[0]).toMatchObject({
			changeType: "meal_swap",
			targetVendor: null,
			affectedItem: "Dinner menu from 2026-10-29 (Chhath Puja)",
		});
	});

	it("omits stale pre-swap meal items when peer slot menu is missing (Sub-option 2A)", () => {
		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: null,
			vendor: "cheftalk_regular",
			baseMeals: [
				makeMeal({ id: 1, mealSlot: "breakfast", items: ["Poha", "Tea"] }),
				makeMeal({ id: 2, mealSlot: "lunch", items: ["Stale Rice", "Stale Dal"] }),
			],
			announcements: [
				makeAnnouncement(
					5,
					"meal_swap",
					{ peerDate: "2026-10-30", peerSlot: "lunch", reason: "Festival swap" },
					{ mealSlot: "lunch", vendor: null },
				),
			],
			peerMealsBySlot: new Map(),
		});

		expect(result.meals.map((m) => m.mealSlot)).toEqual(["breakfast"]);
		expect(result.mealChanges).toHaveLength(1);
		expect(result.mealChanges[0]?.changeType).toBe("meal_swap");
	});

	it("handles unslotted dish_updates: ignores non-matching slots when loaded, preserves when empty", () => {
		const unslottedUpdate = makeAnnouncement(
			7,
			"dish_update",
			{ changeType: "replacement", originalItem: "Idli", newItem: "Medu Vada" },
			{ mealSlot: null, vendor: "cheftalk_regular" },
		);

		const lunchLoaded = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal()],
			announcements: [unslottedUpdate],
		});
		expect(lunchLoaded.meals[0]?.items).toEqual(["Steamed Rice", "Dal Fry", "Aloo Jeera", "Roti"]);
		expect(lunchLoaded.mealChanges).toHaveLength(0);

		const breakfastLoaded = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal({ mealSlot: "breakfast", items: ["Idli", "Sambar"] })],
			announcements: [unslottedUpdate],
		});
		expect(breakfastLoaded.meals[0]?.items).toEqual(["Medu Vada", "Sambar"]);
		expect(breakfastLoaded.mealChanges).toHaveLength(1);

		const emptySlot = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: "cheftalk_regular",
			baseMeals: [],
			announcements: [unslottedUpdate],
		});
		expect(emptySlot.meals).toEqual([]);
		expect(emptySlot.mealChanges).toHaveLength(1);
	});

	it("includes nullable vendor all-vendor additions on single-vendor queries", () => {
		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch" satisfies MealSlot,
			vendor: "cheftalk_jain" satisfies Vendor,
			baseMeals: [makeMeal({ vendor: "cheftalk_jain", items: ["Jain Dal", "Rice"] })],
			announcements: [
				makeAnnouncement(
					8,
					"dish_update",
					{ changeType: "addition", addedItem: "Onam Payasam" },
					{ mealSlot: null, vendor: null },
				),
			],
		});

		expect(result.meals[0]?.items).toEqual(["Jain Dal", "Rice", "Onam Payasam"]);
		expect(result.mealChanges[0]).toMatchObject({
			targetVendor: null,
			changeType: "addition",
			affectedItem: "Onam Payasam",
		});
	});
});
