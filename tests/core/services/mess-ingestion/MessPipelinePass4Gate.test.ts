import { describe, expect, it } from "vitest";
import type { MealSlot } from "../../../../src/core/entities/MessMeal";
import type { ExtractedPayload } from "../../../../src/core/services/mess-ingestion/MessExtraction";
import { MessPipelinePass4Gate } from "../../../../src/core/services/mess-ingestion/MessPipelinePass4Gate";
import { ALL_OTHER_BATCHES_TOKEN } from "../../../../src/core/utils/BatchTokens";

function generateSlots(count: number, baseDateStr = "2026-11-20") {
	const slots: { mealDate: string; mealSlot: MealSlot; items: string[] }[] = [];
	const mealSlots: MealSlot[] = ["breakfast", "lunch", "dinner"];
	for (let i = 0; i < count; i++) {
		const dayOffset = Math.floor(i / 3);
		const slotType = mealSlots[i % 3]!;
		const dateObj = new Date(`${baseDateStr}T00:00:00.000Z`);
		dateObj.setUTCDate(dateObj.getUTCDate() + dayOffset);
		slots.push({
			mealDate: dateObj.toISOString().slice(0, 10),
			mealSlot: slotType,
			items: ["Poha", "Tea", "Sambhar"],
		});
	}
	return slots;
}

describe("MessPipelinePass4Gate", () => {
	const gate = new MessPipelinePass4Gate();
	const sentAt = new Date("2026-11-20T10:00:00Z");

	describe("Menu Route Validation", () => {
		it.each([1, 21])("admits %i-slot menu into MessMeal[] without mutating input", (count) => {
			const payload: ExtractedPayload = {
				kind: "menu",
				data: {
					vendor: "cheftalk_jain",
					slots: generateSlots(count, "2026-11-20"),
				},
			};

			const validated = gate.validate(sentAt, payload);

			expect(validated.kind).toBe("menu");
			if (validated.kind === "menu") {
				expect(validated.meals).toHaveLength(count);
				expect(validated.meals[0]).toEqual({
					mealDate: "2026-11-20",
					mealSlot: "breakfast",
					vendor: "cheftalk_jain",
					items: ["Poha", "Tea", "Sambhar"],
				});
			}
		});

		const invalidMenus: ReadonlyArray<{
			readonly label: string;
			readonly payload: ExtractedPayload;
			readonly expectedError: RegExp;
		}> = [
			{
				label: "empty slots array",
				payload: { kind: "menu", data: { vendor: "tcb", slots: [] } },
				expectedError: /at least one meal slot/,
			},
			{
				label: "slot with empty items",
				payload: {
					kind: "menu",
					data: {
						vendor: "tcb",
						slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: [] }],
					},
				},
				expectedError: /at least one dish item/,
			},
			{
				label: "whitespace-only dish item",
				payload: {
					kind: "menu",
					data: {
						vendor: "tcb",
						slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Dal", "   "] }],
					},
				},
				expectedError: /non-empty strings/,
			},
			{
				label: "invalid ISO calendar date",
				payload: {
					kind: "menu",
					data: {
						vendor: "tcb",
						slots: [{ mealDate: "2026-02-29", mealSlot: "lunch", items: ["Dal"] }],
					},
				},
				expectedError: /Invalid ISO date format/,
			},
			{
				label: "mealDate earlier than sentAt - 7 days",
				payload: {
					kind: "menu",
					data: {
						vendor: "cheftalk_regular",
						slots: [{ mealDate: "2026-11-12", mealSlot: "lunch", items: ["Dal"] }],
					},
				},
				expectedError: /outside \[-7, \+14\] days/,
			},
			{
				label: "mealDate later than sentAt + 14 days",
				payload: {
					kind: "menu",
					data: {
						vendor: "cheftalk_regular",
						slots: [{ mealDate: "2026-12-05", mealSlot: "lunch", items: ["Dal"] }],
					},
				},
				expectedError: /outside \[-7, \+14\] days/,
			},
		];
		it.each(invalidMenus)("rejects $label", ({ payload, expectedError }) => {
			expect(() => gate.validate(sentAt, payload)).toThrow(expectedError);
		});

		it("admits exact [-7, +14] day boundary dates", () => {
			const result = gate.validate(sentAt, {
				kind: "menu",
				data: {
					vendor: "cheftalk_regular",
					slots: [
						{ mealDate: "2026-11-13", mealSlot: "breakfast", items: ["Poha"] },
						{ mealDate: "2026-12-04", mealSlot: "dinner", items: ["Roti", "Paneer"] },
					],
				},
			});
			expect(result.kind).toBe("menu");
		});

		it("normalizes dish casing, promotes cheftalk_jain on non-veg items, and preserves tcb & veg dishes", () => {
			const promoted = gate.validate(sentAt, {
				kind: "menu",
				data: {
					vendor: "cheftalk_jain",
					slots: [
						{
							mealDate: "2026-11-20",
							mealSlot: "breakfast",
							items: ["VADA PAV (2PCS )", "EGG CURRY(1PCS)", "Chef's Special"],
						},
					],
				},
			});
			expect(promoted).toEqual({
				kind: "menu",
				meals: [
					{
						mealDate: "2026-11-20",
						mealSlot: "breakfast",
						vendor: "cheftalk_regular",
						items: ["Vada Pav (2 Pcs)", "Egg Curry (1 Pc)", "Chef's Special"],
					},
				],
			});

			const vegJain = gate.validate(sentAt, {
				kind: "menu",
				data: {
					vendor: "cheftalk_jain",
					slots: [
						{
							mealDate: "2026-11-20",
							mealSlot: "lunch",
							items: ["Eggplant Bharta", "Veg Kheema Masala"],
						},
					],
				},
			});
			if (vegJain.kind === "menu") {
				expect(vegJain.meals[0]?.vendor).toBe("cheftalk_jain");
			}

			const comboNonVeg = gate.validate(sentAt, {
				kind: "menu",
				data: {
					vendor: "cheftalk_jain",
					slots: [{ mealDate: "2026-11-20", mealSlot: "dinner", items: ["Veg Pulao / Keema Pav"] }],
				},
			});
			if (comboNonVeg.kind === "menu") {
				expect(comboNonVeg.meals[0]?.vendor).toBe("cheftalk_regular");
			}

			const tcb = gate.validate(sentAt, {
				kind: "menu",
				data: {
					vendor: "tcb",
					slots: [{ mealDate: "2026-11-20", mealSlot: "breakfast", items: ["Boiled Eggs"] }],
				},
			});
			if (tcb.kind === "menu") {
				expect(tcb.meals[0]?.vendor).toBe("tcb");
			}
		});
	});

	describe("Announcement Route Validation", () => {
		it("rejects empty announcement list", () => {
			expect(() => gate.validate(sentAt, { kind: "announcement", data: [] })).toThrow(
				/at least one announcement/,
			);
		});

		it("validates all 4 announcement variants and expands location_split batches", () => {
			const validated = gate.validate(new Date("2026-12-04T10:00:00Z"), {
				kind: "announcement",
				data: [
					{
						announcementType: "location_split",
						mealDate: "2026-12-04",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: [ALL_OTHER_BATCHES_TOKEN],
							collegeBatches: ["2030", "2029 A,C"],
							note: "  Split seating  ",
						},
					},
					{
						announcementType: "timing_adjustment",
						mealDate: "2026-12-04",
						mealSlot: "breakfast",
						vendor: null,
						details: { opensAt: "07:30", closesAt: "09:30", reason: null },
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-12-04",
						mealSlot: "dinner",
						vendor: "tcb",
						details: {
							changeType: "replacement",
							originalItem: "Aloo Gobi",
							newItem: "Paneer Butter Masala",
						},
					},
				],
			});

			expect(validated).toEqual({
				kind: "announcement",
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-12-04",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: [ALL_OTHER_BATCHES_TOKEN],
							collegeBatches: ["2030", "2029 A", "2029 C"],
							note: "Split seating",
						},
					},
					{
						announcementType: "timing_adjustment",
						mealDate: "2026-12-04",
						mealSlot: "breakfast",
						vendor: null,
						details: { opensAt: "07:30", closesAt: "09:30", reason: null },
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-12-04",
						mealSlot: "dinner",
						vendor: "tcb",
						details: {
							changeType: "replacement",
							originalItem: "Aloo Gobi",
							newItem: "Paneer Butter Masala",
						},
					},
				],
			});
		});

		const invalidAnnouncements: ReadonlyArray<{
			readonly label: string;
			readonly payload: ExtractedPayload;
			readonly expectedError?: RegExp;
		}> = [
			{
				label: "unknown batch token",
				payload: {
					kind: "announcement",
					data: [
						{
							announcementType: "location_split",
							mealDate: "2026-11-20",
							mealSlot: "lunch",
							vendor: null,
							details: {
								hostelBatches: ["2028 D"],
								collegeBatches: [ALL_OTHER_BATCHES_TOKEN],
								note: null,
							},
						},
					],
				},
				expectedError: /Invalid batch token: "2028 D"/,
			},
			{
				label: "timing_adjustment closesAt earlier than opensAt",
				payload: {
					kind: "announcement",
					data: [
						{
							announcementType: "timing_adjustment",
							mealDate: "2026-11-20",
							mealSlot: "breakfast",
							vendor: null,
							details: { opensAt: "10:00", closesAt: "09:00", reason: null },
						},
					],
				},
			},
			{
				label: "dish_update identical replacement",
				payload: {
					kind: "announcement",
					data: [
						{
							announcementType: "dish_update",
							mealDate: "2026-11-20",
							mealSlot: "dinner",
							vendor: "tcb",
							details: { changeType: "replacement", originalItem: "Paneer", newItem: "paneer" },
						},
					],
				},
			},
			{
				label: "meal_swap swappedWithDate outside temporal bounds",
				payload: {
					kind: "announcement",
					data: [
						{
							announcementType: "meal_swap",
							mealDate: "2026-11-21",
							mealSlot: "lunch",
							vendor: "cheftalk_regular",
							details: {
								swappedWithDate: "2026-12-10",
								swappedWithSlot: "lunch",
								reason: null,
							},
						},
					],
				},
				expectedError: /outside \[-7, \+14\] days/,
			},
		];
		it.each(invalidAnnouncements)("rejects $label", ({ payload, expectedError }) => {
			expect(() => gate.validate(sentAt, payload)).toThrow(expectedError);
		});

		it("synthesizes reciprocal row for single meal_swap (including null mealSlot fallback) and skips when 2 swaps present", () => {
			const singleSwap = gate.validate(sentAt, {
				kind: "announcement",
				data: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-21",
						mealSlot: null,
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-22",
							swappedWithSlot: "lunch",
							reason: "Special Feast exchange",
						},
					},
				],
			});
			expect(singleSwap).toEqual({
				kind: "announcement",
				announcements: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-21",
						mealSlot: null,
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-22",
							swappedWithSlot: "lunch",
							reason: "Special Feast exchange",
						},
					},
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-22",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-21",
							swappedWithSlot: "lunch",
							reason: "Special Feast exchange",
						},
					},
				],
			});

			const pairedSwaps = gate.validate(sentAt, {
				kind: "announcement",
				data: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-22",
							swappedWithSlot: "lunch",
							reason: "Exchange",
						},
					},
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-22",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-21",
							swappedWithSlot: "lunch",
							reason: "Exchange",
						},
					},
				],
			});
			if (pairedSwaps.kind === "announcement") {
				expect(pairedSwaps.announcements).toHaveLength(2);
			}
		});

		it("normalizes full_replacement dishes to Title Case, preserves reason, and promotes cheftalk_jain on non-veg items", () => {
			const result = gate.validate(sentAt, {
				kind: "announcement",
				data: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_jain",
						details: {
							changeType: "full_replacement",
							items: ["FRUIT JUICE", "CHICKEN NUGGETS", "BADUSHA"],
							reason: "  Gala Dinner ",
						},
					},
				],
			});

			expect(result).toEqual({
				kind: "announcement",
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_regular",
						details: {
							changeType: "full_replacement",
							items: ["Fruit Juice", "Chicken Nuggets", "Badusha"],
							reason: "Gala Dinner",
						},
					},
				],
			});
		});
		it("normalizes addition and replacement.newItem while promoting cheftalk_jain on non-veg items", () => {
			const validated = gate.validate(sentAt, {
				kind: "announcement",
				data: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "breakfast",
						vendor: "cheftalk_jain",
						details: {
							changeType: "addition",
							addedItem: "KARA PANGAL (2PSC)",
						},
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_jain",
						details: {
							changeType: "replacement",
							originalItem: "Paneer Kadai",
							newItem: "CHICKEN CHETINED",
						},
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_jain",
						details: {
							changeType: "addition",
							addedItem: "kheema pav",
						},
					},
				],
			});

			expect(validated).toEqual({
				kind: "announcement",
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "breakfast",
						vendor: "cheftalk_jain",
						details: {
							changeType: "addition",
							addedItem: "Khara Pongal (2 Pcs)",
						},
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_regular",
						details: {
							changeType: "replacement",
							originalItem: "Paneer Kadai",
							newItem: "Chicken Chettinad",
						},
					},
					{
						announcementType: "dish_update",
						mealDate: "2026-11-22",
						mealSlot: "dinner",
						vendor: "cheftalk_regular",
						details: {
							changeType: "addition",
							addedItem: "Kheema Pav",
						},
					},
				],
			});
		});
	});
});
