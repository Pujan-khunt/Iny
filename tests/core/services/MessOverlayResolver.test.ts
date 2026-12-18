/**
 * Unit tests for the pure MessOverlayResolver domain service.
 */
import { describe, expect, it } from "vitest";
import type { MealSlot, MessMeal, Vendor } from "../../../src/core/entities/MessMeal";
import type {
	DishUpdatePayload,
	LocationSplitPayload,
	MealSwapPayload,
	TimingAdjustmentPayload,
} from "../../../src/core/entities/MessAnnouncement";
import {
	resolveMealOverlays,
	toPeerSlotKey,
	type DishUpdateAnnouncementRecord,
	type LocationSplitAnnouncementRecord,
	type MealSwapAnnouncementRecord,
	type MessAnnouncementRecord,
	type TimingAdjustmentAnnouncementRecord,
} from "../../../src/core/services/MessOverlayResolver";

const BASE_TIME = new Date("2026-10-28T06:00:00Z");

interface AnnouncementOverrides {
	readonly mealDate?: string;
	readonly mealSlot?: MealSlot | null;
	readonly vendor?: Vendor | null;
	readonly ingestedAt?: Date;
}

function makeMeal(overrides: Partial<MessMeal> = {}): MessMeal {
	return {
		mealDate: "2026-10-28",
		mealSlot: "lunch",
		vendor: "cheftalk_regular",
		items: ["Steamed Rice", "Dal Fry", "Aloo Jeera", "Roti"],
		...overrides,
	};
}

function makeAnnouncement(
	id: number,
	announcementType: "location_split",
	details: LocationSplitPayload,
	overrides?: AnnouncementOverrides,
): LocationSplitAnnouncementRecord;
function makeAnnouncement(
	id: number,
	announcementType: "timing_adjustment",
	details: TimingAdjustmentPayload,
	overrides?: AnnouncementOverrides,
): TimingAdjustmentAnnouncementRecord;
function makeAnnouncement(
	id: number,
	announcementType: "dish_update",
	details: DishUpdatePayload,
	overrides?: AnnouncementOverrides,
): DishUpdateAnnouncementRecord;
function makeAnnouncement(
	id: number,
	announcementType: "meal_swap",
	details: MealSwapPayload,
	overrides?: AnnouncementOverrides,
): MealSwapAnnouncementRecord;
function makeAnnouncement(
	id: number,
	announcementType: MessAnnouncementRecord["announcementType"],
	details: MessAnnouncementRecord["details"],
	overrides: AnnouncementOverrides = {},
): MessAnnouncementRecord {
	const base = {
		id,
		mealDate: overrides.mealDate ?? "2026-10-28",
		mealSlot: overrides.mealSlot === undefined ? "lunch" : overrides.mealSlot,
		vendor: overrides.vendor === undefined ? "cheftalk_regular" : overrides.vendor,
		ingestedAt: overrides.ingestedAt ?? new Date(BASE_TIME.getTime() + id * 60_000),
	};
	switch (announcementType) {
		case "location_split":
			return { ...base, announcementType, details: details as LocationSplitPayload };
		case "timing_adjustment":
			return { ...base, announcementType, details: details as TimingAdjustmentPayload };
		case "dish_update":
			return { ...base, announcementType, details: details as DishUpdatePayload };
		case "meal_swap":
			return { ...base, announcementType, details: details as MealSwapPayload };
	}
}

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
				// Duplicate addition should not duplicate item in meal.items or mealChanges
				makeAnnouncement(4, "dish_update", {
					changeType: "addition",
					addedItem: "gulab jamun",
				}),
			],
		});

		expect(result.meals[0]?.items).toEqual(["Steamed Rice", "Paneer Tikka", "Roti", "Gulab Jamun"]);
		expect(result.mealChanges).toHaveLength(3);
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
					reason: null,
				}),
			],
		});

		expect(fullReplaced.meals[0]?.items).toEqual(["Veg Biryani", "Raita", "Papad"]);
		expect(fullReplaced.mealChanges[0]).toMatchObject({
			changeType: "full_replacement",
			affectedItem: "Menu updated",
		});
	});

	it("resolves meal_swap from peer slot and applies subsequent dish_update overlays", () => {
		const peerMeal = makeMeal({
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
					{ swappedWithDate: "2026-10-29", swappedWithSlot: "dinner", reason: "Chhath Puja" },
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
				makeMeal({ mealSlot: "breakfast", items: ["Poha", "Tea"] }),
				makeMeal({ mealSlot: "lunch", items: ["Stale Rice", "Stale Dal"] }),
			],
			announcements: [
				makeAnnouncement(
					5,
					"meal_swap",
					{ swappedWithDate: "2026-10-30", swappedWithSlot: "lunch", reason: "Festival swap" },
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

	it("filters out announcements for other dates, slots, or vendors and sorts by ingestedAt then id", () => {
		const sameTime = new Date("2026-10-28T07:00:00Z");
		const baseMeal = makeMeal({ items: ["Dal Fry", "Roti"] });
		const result = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [baseMeal],
			announcements: [
				// Should apply second (same timestamp, higher id)
				makeAnnouncement(
					2,
					"dish_update",
					{ changeType: "replacement", originalItem: "Rajma", newItem: "Chole" },
					{ ingestedAt: sameTime },
				),
				// Ignored: wrong date, wrong slot, wrong vendor
				makeAnnouncement(
					3,
					"dish_update",
					{ changeType: "addition", addedItem: "Wrong Date" },
					{ mealDate: "2026-10-29" },
				),
				makeAnnouncement(
					4,
					"dish_update",
					{ changeType: "addition", addedItem: "Wrong Slot" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					5,
					"dish_update",
					{ changeType: "addition", addedItem: "Wrong Vendor" },
					{ vendor: "tcb" },
				),
				// Should apply first (same timestamp, lower id)
				makeAnnouncement(
					1,
					"dish_update",
					{ changeType: "replacement", originalItem: "Dal Fry", newItem: "Rajma" },
					{ ingestedAt: sameTime },
				),
			],
		});

		expect(result.meals[0]?.items).toEqual(["Chole", "Roti"]);
		expect(baseMeal.items).toEqual(["Dal Fry", "Roti"]);
		expect(result.mealChanges.map((c) => c.affectedItem)).toEqual(["Rajma", "Chole"]);
	});

	it("inserts swapped peer slot when base menu is absent, handles all-vendor swaps, and skips unslotted full-day swaps", () => {
		const peerMap = new Map<string, readonly MessMeal[]>([
			[
				toPeerSlotKey("2026-10-29", "dinner"),
				[
					makeMeal({
						mealDate: "2026-10-29",
						mealSlot: "dinner",
						vendor: "tcb",
						items: ["Khichdi"],
					}),
					makeMeal({
						mealDate: "2026-10-29",
						mealSlot: "dinner",
						vendor: "cheftalk_regular",
						items: ["Biryani"],
					}),
				],
			],
		]);

		const inserted = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: null,
			vendor: null,
			baseMeals: [
				makeMeal({ mealSlot: "breakfast", vendor: "cheftalk_regular", items: ["Poha"] }),
				makeMeal({ mealSlot: "lunch", vendor: "cheftalk_jain", items: ["Jain Dal"] }),
			],
			announcements: [
				makeAnnouncement(
					1,
					"meal_swap",
					{ swappedWithDate: "2026-10-29", swappedWithSlot: "dinner", reason: null },
					{ mealSlot: "lunch", vendor: null },
				),
				makeAnnouncement(
					2,
					"meal_swap",
					{ swappedWithDate: "2026-10-29", swappedWithSlot: "breakfast", reason: null },
					{ mealSlot: null, vendor: null },
				),
			],
			peerMealsBySlot: peerMap,
		});

		expect(inserted.meals).toEqual([
			{
				mealDate: "2026-10-28",
				mealSlot: "breakfast",
				vendor: "cheftalk_regular",
				items: ["Poha"],
			},
			{ mealDate: "2026-10-28", mealSlot: "lunch", vendor: "tcb", items: ["Khichdi"] },
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Biryani"],
			},
		]);
		expect(inserted.mealChanges).toEqual([
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				targetVendor: null,
				changeType: "meal_swap",
				affectedItem: "Dinner menu from 2026-10-29",
				originalItem: "Lunch menu",
			},
		]);

		const missingBaseAndPeer = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [],
			announcements: [
				makeAnnouncement(
					4,
					"meal_swap",
					{ swappedWithDate: "2026-10-30", swappedWithSlot: "dinner", reason: null },
					{ mealSlot: "lunch", vendor: "cheftalk_regular" },
				),
			],
		});
		expect(missingBaseAndPeer.meals).toEqual([]);
		expect(missingBaseAndPeer.mealChanges).toHaveLength(1);

		const vendorScoped = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			baseMeals: [
				makeMeal({ vendor: "cheftalk_regular", items: ["Old Regular"] }),
				makeMeal({ vendor: "tcb", items: ["TCB Meal"] }),
			],
			announcements: [
				makeAnnouncement(
					3,
					"meal_swap",
					{ swappedWithDate: "2026-10-29", swappedWithSlot: "dinner", reason: null },
					{ vendor: "cheftalk_regular" },
				),
			],
			peerMealsBySlot: peerMap,
		});
		expect(vendorScoped.meals.find((m) => m.vendor === "cheftalk_regular")?.items).toEqual([
			"Biryani",
		]);
		expect(vendorScoped.meals.find((m) => m.vendor === "tcb")?.items).toEqual(["TCB Meal"]);
	});

	it("applies unslotted cancellation gating, keeps unmatched slotted banners, and scopes vendor updates", () => {
		const unslottedCancel = makeAnnouncement(
			1,
			"dish_update",
			{ changeType: "cancellation", cancelledItem: "Idli" },
			{ mealSlot: null, vendor: null },
		);

		const unmatchedLunch = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			baseMeals: [makeMeal({ vendor: "cheftalk_regular", items: ["Rice", "Dal"] })],
			announcements: [unslottedCancel],
		});
		expect(unmatchedLunch.mealChanges).toEqual([]);

		const emptyBreakfast = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: null,
			baseMeals: [],
			announcements: [unslottedCancel],
		});
		expect(emptyBreakfast.mealChanges).toHaveLength(1);

		const matchedBreakfast = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "breakfast",
			vendor: null,
			baseMeals: [makeMeal({ mealSlot: "breakfast", items: ["Idli", "Sambar"] })],
			announcements: [unslottedCancel],
		});
		expect(matchedBreakfast.meals[0]?.items).toEqual(["Sambar"]);
		expect(matchedBreakfast.mealChanges).toHaveLength(1);

		const slottedUnmatchedAndVendorScoped = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: null,
			baseMeals: [
				makeMeal({ vendor: "cheftalk_regular", items: ["Rice"] }),
				makeMeal({ vendor: "cheftalk_jain", items: ["Jain Dal"] }),
			],
			announcements: [
				makeAnnouncement(
					2,
					"dish_update",
					{ changeType: "replacement", originalItem: "Nonexistent", newItem: "Salad" },
					{ mealSlot: "lunch", vendor: "cheftalk_jain" },
				),
				makeAnnouncement(
					3,
					"dish_update",
					{ changeType: "cancellation", cancelledItem: "Nonexistent" },
					{ mealSlot: "lunch", vendor: "cheftalk_regular" },
				),
			],
		});
		expect(slottedUnmatchedAndVendorScoped.mealChanges).toHaveLength(2);
	});

	it("projects timing_adjustment and location_split overlays end-to-end with slot inheritance", () => {
		const slotScoped = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [],
			announcements: [
				makeAnnouncement(
					1,
					"timing_adjustment",
					{ opensAt: "20:00", closesAt: "22:30", reason: "Guest lecture" },
					{ mealSlot: null, vendor: null },
				),
				makeAnnouncement(
					2,
					"location_split",
					{ hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: "Dinner in hostel" },
					{ mealSlot: null, vendor: null },
				),
			],
		});

		expect(slotScoped.timingExtensions).toEqual([
			{
				mealDate: "2026-10-28",
				mealSlot: "dinner",
				targetVendor: null,
				extendedTimings: "8:00 PM - 10:30 PM (Guest lecture)",
			},
		]);
		expect(slotScoped.locationDetail).toEqual({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			hostelBatches: ["ALL_BATCHES"],
			collegeBatches: [],
			note: "Dinner in hostel",
		});

		const fullDayDefaulted = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: null,
			vendor: null,
			baseMeals: [],
			announcements: [
				makeAnnouncement(
					3,
					"timing_adjustment",
					{ opensAt: "12:30", closesAt: null, reason: null },
					{ mealSlot: null, vendor: null },
				),
			],
		});
		expect(fullDayDefaulted.timingExtensions[0]?.mealSlot).toBe("lunch");
	});

	it("deduplicates repeated reminders and supersedes latest-wins overlays per scope", () => {
		const emptyBaseDuplicates = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [],
			announcements: [
				makeAnnouncement(
					1,
					"dish_update",
					{ changeType: "addition", addedItem: "Gulab Jamun" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					2,
					"dish_update",
					{ changeType: "addition", addedItem: "gulab jamun" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					3,
					"dish_update",
					{ changeType: "replacement", originalItem: "Dal Fry", newItem: "Rajma" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					4,
					"dish_update",
					{ changeType: "replacement", originalItem: "dal fry", newItem: "rajma" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					5,
					"dish_update",
					{ changeType: "cancellation", cancelledItem: "Papad" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					6,
					"dish_update",
					{ changeType: "cancellation", cancelledItem: "papad" },
					{ mealSlot: "dinner" },
				),
			],
		});
		expect(emptyBaseDuplicates.mealChanges.map((c) => c.changeType)).toEqual([
			"addition",
			"replacement",
			"cancellation",
		]);

		const addCancelReAdd = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal({ mealSlot: "dinner", items: ["Dal Fry"] })],
			announcements: [
				makeAnnouncement(
					1,
					"dish_update",
					{ changeType: "addition", addedItem: "Gulab Jamun" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					2,
					"dish_update",
					{ changeType: "cancellation", cancelledItem: "Gulab Jamun" },
					{ mealSlot: "dinner" },
				),
				makeAnnouncement(
					3,
					"dish_update",
					{ changeType: "addition", addedItem: "Gulab Jamun" },
					{ mealSlot: "dinner" },
				),
			],
		});
		expect(addCancelReAdd.meals[0]?.items).toEqual(["Dal Fry", "Gulab Jamun"]);
		expect(addCancelReAdd.mealChanges.map((c) => c.changeType)).toEqual([
			"addition",
			"cancellation",
			"addition",
		]);

		const peerMap = new Map<string, readonly MessMeal[]>([
			[
				toPeerSlotKey("2026-10-29", "dinner"),
				[makeMeal({ mealDate: "2026-10-29", mealSlot: "dinner", items: ["Biryani"] })],
			],
			[
				toPeerSlotKey("2026-10-30", "lunch"),
				[makeMeal({ mealDate: "2026-10-30", mealSlot: "lunch", items: ["Khichdi"] })],
			],
		]);
		const latestWins = resolveMealOverlays({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			vendor: "cheftalk_regular",
			baseMeals: [makeMeal({ mealSlot: "lunch" })],
			peerMealsBySlot: peerMap,
			announcements: [
				makeAnnouncement(1, "meal_swap", {
					swappedWithDate: "2026-10-29",
					swappedWithSlot: "dinner",
					reason: null,
				}),
				makeAnnouncement(2, "meal_swap", {
					swappedWithDate: "2026-10-30",
					swappedWithSlot: "lunch",
					reason: "Updated",
				}),
				makeAnnouncement(3, "dish_update", {
					changeType: "full_replacement",
					items: ["Poha"],
					reason: null,
				}),
				makeAnnouncement(4, "dish_update", {
					changeType: "full_replacement",
					items: ["Pulao", "Raita"],
					reason: "Special Feast",
				}),
				makeAnnouncement(
					5,
					"timing_adjustment",
					{ opensAt: null, closesAt: "14:30", reason: null },
					{ vendor: "cheftalk_regular" },
				),
				makeAnnouncement(
					6,
					"timing_adjustment",
					{ opensAt: null, closesAt: "15:00", reason: "Extended" },
					{ vendor: "cheftalk_regular" },
				),
				makeAnnouncement(
					7,
					"timing_adjustment",
					{ opensAt: "12:00", closesAt: "14:00", reason: null },
					{ vendor: null },
				),
			],
		});
		expect(latestWins.meals[0]?.items).toEqual(["Pulao", "Raita"]);
		expect(latestWins.mealChanges).toEqual([
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				targetVendor: "cheftalk_regular",
				changeType: "meal_swap",
				affectedItem: "Lunch menu from 2026-10-30 (Updated)",
				originalItem: "Lunch menu",
			},
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				targetVendor: "cheftalk_regular",
				changeType: "full_replacement",
				affectedItem: "Special Feast",
				originalItem: null,
			},
		]);
		expect(latestWins.timingExtensions).toEqual([
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				targetVendor: "cheftalk_regular",
				extendedTimings: "Open until 3:00 PM (Extended)",
			},
			{
				mealDate: "2026-10-28",
				mealSlot: "lunch",
				targetVendor: null,
				extendedTimings: "12:00 PM - 2:00 PM",
			},
		]);
	});

	it("populates in-memory meals from full_replacement when baseMeals is empty and overrides base menu when loaded", () => {
		const galaPoster = makeAnnouncement(
			1,
			"dish_update",
			{
				changeType: "full_replacement",
				items: ["Fruit Juice", "Paneer Maharaja", "Ice Cream"],
				reason: "Gala Dinner",
			},
			{ mealDate: "2026-12-20", mealSlot: "dinner", vendor: "cheftalk_regular" },
		);

		const singleSlotNoBase = resolveMealOverlays({
			mealDate: "2026-12-20",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [],
			announcements: [galaPoster],
		});
		expect(singleSlotNoBase.meals).toEqual([
			{
				mealDate: "2026-12-20",
				mealSlot: "dinner",
				vendor: "cheftalk_regular",
				items: ["Fruit Juice", "Paneer Maharaja", "Ice Cream"],
			},
		]);
		expect(singleSlotNoBase.mealChanges).toEqual([
			{
				mealDate: "2026-12-20",
				mealSlot: "dinner",
				targetVendor: "cheftalk_regular",
				changeType: "full_replacement",
				affectedItem: "Gala Dinner",
				originalItem: null,
			},
		]);

		const fullDayNoBase = resolveMealOverlays({
			mealDate: "2026-12-20",
			mealSlot: null,
			vendor: null,
			baseMeals: [],
			announcements: [galaPoster],
		});
		expect(fullDayNoBase.meals).toHaveLength(1);
		expect(fullDayNoBase.meals[0]?.mealSlot).toBe("dinner");

		const withBaseLoaded = resolveMealOverlays({
			mealDate: "2026-12-20",
			mealSlot: "dinner",
			vendor: "cheftalk_regular",
			baseMeals: [
				makeMeal({
					mealDate: "2026-12-20",
					mealSlot: "dinner",
					vendor: "cheftalk_regular",
					items: ["Gala Dinner"],
				}),
			],
			announcements: [galaPoster],
		});
		expect(withBaseLoaded.meals[0]?.items).toEqual(["Fruit Juice", "Paneer Maharaja", "Ice Cream"]);
	});
});
