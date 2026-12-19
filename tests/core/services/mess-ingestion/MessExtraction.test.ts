import { describe, expect, it } from "vitest";
import type { JsonLLMResponse } from "../../../../src/core/ports/JsonLLMPort";
import {
	isNonVegDish,
	normalizeAnnouncementExtraction,
	normalizeDateTypo,
	normalizeDishName,
	normalizeMenuExtraction,
	parseAndNormalizeExtraction,
	toWireExtraction,
} from "../../../../src/core/services/mess-ingestion/MessExtraction";

function createLlmResponse(data: unknown): JsonLLMResponse {
	return {
		rawContent: JSON.stringify(data),
		data,
		usage: {
			cachedPromptTokens: 100,
			uncachedPromptTokens: 50,
			completionTokens: 25,
			reasoningTokens: 0,
		},
		finishReason: "stop",
		model: "deepseek-flash",
	};
}

describe("MessExtraction", () => {
	describe("normalizeDishName", () => {
		const cases = [
			{ raw: "POORI", expected: "Poori" },
			{ raw: "VADA PAV (2PCS )", expected: "Vada Pav (2 Pcs)" },
			{ raw: "EGG CURRY(1PCS)", expected: "Egg Curry (1 Pc)" },
			{ raw: "BOILD EGG (1PS)", expected: "Boiled Egg (1 Pc)" },
			{ raw: "Msala Vada (2psc)", expected: "Masala Vada (2 Pcs)" },
			{ raw: "MENDU VADA 2 PS", expected: "Medu Vada 2 Pcs" },
			{ raw: "Kesari Bhat (1serve)", expected: "Kesari Bhat (1 Serve)" },
			{ raw: "Kara Pangal", expected: "Khara Pongal" },
			{ raw: "Balusal", expected: "Balushahi" },
			{ raw: "Balushah", expected: "Balushahi" },
			{ raw: "Chicken Chetined", expected: "Chicken Chettinad" },
			{ raw: "Cabbage Coleslow Salad", expected: "Cabbage Coleslaw Salad" },
			{ raw: "Corrionder rice", expected: "Coriander Rice" },
			{ raw: "Pullyogere Rice", expected: "Puliyogare Rice" },
			{ raw: "Kaddu ki sbji", expected: "Kaddu Ki Sabji" },
			{ raw: "Frymes", expected: "Fryums" },
			{ raw: "JeerRice", expected: "Jeera Rice" },
			{ raw: "YELOOW DAL", expected: "Yellow Dal" },
			{ raw: "Wthite Rice", expected: "White Rice" },
			{ raw: "Kadhi Paneer", expected: "Kadai Paneer" },
			{ raw: "Kadhi Pakoda", expected: "Kadhi Pakoda" },
			{ raw: "ALOO PAROTA", expected: "Aloo Paratha" },
			{ raw: "Kerala Parotta", expected: "Kerala Parotta" },
			{ raw: "Dam Aloo", expected: "Dum Aloo" },
			{ raw: "Semi Upma", expected: "Semiya Upma" },
			{ raw: "MISS PAV (2ps)", expected: "Misal Pav (2 Pcs)" },
			{ raw: "FRUITS JUICE", expected: "Fruit Juice" },
			{ raw: "Gobi 65", expected: "Gobi 65" },
			{ raw: "  tea / coffee  ", expected: "Tea / Coffee" },
			{ raw: "Chef's Special", expected: "Chef's Special" },
			{ raw: "dal-makhani,rice+roti&curd", expected: "Dal-Makhani,Rice+Roti&Curd" },
		];
		it.each(cases)("normalizes $raw -> $expected", ({ raw, expected }) => {
			expect(normalizeDishName(raw)).toBe(expected);
		});
	});

	describe("normalizeDateTypo", () => {
		const cases = [
			{ raw: "", expected: "" },
			{ raw: "2029-11-16", expected: "2026-11-16" },
			{ raw: "2029/11/16", expected: "2026/11/16" },
			{ raw: "16/11/29", expected: "16/11/2026" },
			{ raw: "2026-10-29", expected: "2026-10-29" },
		];
		it.each(cases)("normalizes $raw -> $expected", ({ raw, expected }) => {
			expect(normalizeDateTypo(raw, 2026)).toBe(expected);
		});
	});

	describe("isNonVegDish", () => {
		const dishCases: ReadonlyArray<{ readonly dish: string; readonly expected: boolean }> = [
			{ dish: "Boiled Egg-1PC", expected: true },
			{ dish: "Chicken Kheema Mutter", expected: true },
			{ dish: "Kheema Matar", expected: true },
			{ dish: "Keema Pav", expected: true },
			{ dish: "French Fries / Chicken Nuggets", expected: true },
			{ dish: "Veg Pulao / Keema Pav", expected: true },
			{ dish: "Cheese Omelette", expected: true },
			{ dish: "Fish Curry", expected: true },
			{ dish: "Mutton Rogan Josh", expected: true },
			{ dish: "Prawns Fry", expected: true },
			{ dish: "Veg Kheema Masala", expected: false },
			{ dish: "Veg Masala Kheema", expected: false },
			{ dish: "Soya Keema", expected: false },
			{ dish: "Paneer Kheema", expected: false },
			{ dish: "Veg Omelette", expected: false },
			{ dish: "Eggplant Curry", expected: false },
			{ dish: "Eggless Cake", expected: false },
			{ dish: "12345", expected: false },
		];
		it.each(dishCases)("classifies $dish as non-veg=$expected", ({ dish, expected }) => {
			expect(isNonVegDish(dish)).toBe(expected);
		});
	});

	describe("normalizeMenuExtraction", () => {
		it("fixes 2029 date typos using IST year and promotes cheftalk_jain with non-veg items", () => {
			// 2026-12-31T20:00:00Z is 2027-01-01 01:30 IST
			const sentAt = new Date("2026-12-31T20:00:00Z");
			const input = {
				vendor: "cheftalk_jain" as const,
				slots: [
					{ mealDate: "2029-01-01", mealSlot: "breakfast" as const, items: ["Boiled Egg", "Tea"] },
				],
			};

			const normalized = normalizeMenuExtraction(input, sentAt);

			expect(normalized).toEqual({
				vendor: "cheftalk_regular",
				slots: [{ mealDate: "2027-01-01", mealSlot: "breakfast", items: ["Boiled Egg", "Tea"] }],
			});
			// Pure: input is not mutated
			expect(input.vendor).toBe("cheftalk_jain");
			expect(input.slots[0]?.mealDate).toBe("2029-01-01");
		});

		it("preserves cheftalk_jain for veg dishes like Eggplant, promotes kheema, and preserves tcb with non-veg", () => {
			const sentAt = new Date("2026-11-20T10:00:00Z");
			expect(
				normalizeMenuExtraction(
					{
						vendor: "cheftalk_jain",
						slots: [{ mealDate: "2026-11-20", mealSlot: "lunch", items: ["Eggplant Curry"] }],
					},
					sentAt,
				).vendor,
			).toBe("cheftalk_jain");

			expect(
				normalizeMenuExtraction(
					{
						vendor: "cheftalk_jain",
						slots: [{ mealDate: "2026-11-20", mealSlot: "dinner", items: ["Kheema Matar"] }],
					},
					sentAt,
				).vendor,
			).toBe("cheftalk_regular");

			expect(
				normalizeMenuExtraction(
					{
						vendor: "cheftalk_jain",
						slots: [{ mealDate: "2026-11-20", mealSlot: "dinner", items: ["Veg Kheema Masala"] }],
					},
					sentAt,
				).vendor,
			).toBe("cheftalk_jain");

			expect(
				normalizeMenuExtraction(
					{
						vendor: "tcb",
						slots: [{ mealDate: "2026-11-20", mealSlot: "dinner", items: ["Chicken Curry"] }],
					},
					sentAt,
				).vendor,
			).toBe("tcb");
		});
	});

	describe("normalizeAnnouncementExtraction", () => {
		it("fixes date typos including meal_swap target, expands batch tokens, and leaves others intact", () => {
			const sentAt = new Date("2026-11-20T10:00:00Z");
			const items = [
				{
					announcementType: "location_split" as const,
					mealDate: "2029-11-20",
					mealSlot: "lunch" as const,
					vendor: null,
					details: {
						hostelBatches: ["2024 batch", "2025 A,C"],
						collegeBatches: ["ALL_OTHER_BATCHES"],
						note: null,
					},
				},
				{
					announcementType: "meal_swap" as const,
					mealDate: "2029-11-21",
					mealSlot: "dinner" as const,
					vendor: "cheftalk_regular" as const,
					details: {
						swappedWithDate: "2029-11-22",
						swappedWithSlot: "dinner" as const,
						reason: null,
					},
				},
				{
					announcementType: "timing_adjustment" as const,
					mealDate: "2029-11-20",
					mealSlot: "lunch" as const,
					vendor: null,
					details: { opensAt: "12:00", closesAt: "15:00", reason: "Extended" },
				},
			];

			const normalized = normalizeAnnouncementExtraction(items, sentAt);

			expect(normalized[0]).toMatchObject({
				mealDate: "2026-11-20",
				details: {
					hostelBatches: ["2028", "2029 A", "2029 C"],
					collegeBatches: ["ALL_OTHER_BATCHES"],
				},
			});
			expect(normalized[1]).toMatchObject({
				mealDate: "2026-11-21",
				details: { swappedWithDate: "2026-11-22", swappedWithSlot: "dinner", reason: null },
			});
			expect(normalized[2]).toMatchObject({
				mealDate: "2026-11-20",
				details: { opensAt: "12:00", closesAt: "15:00", reason: "Extended" },
			});
		});
	});

	describe("parseAndNormalizeExtraction", () => {
		const sentAt = new Date("2026-11-20T10:00:00Z");

		it("parses and normalizes both menu and announcement payloads into ExtractedPayload", () => {
			const menu = parseAndNormalizeExtraction(
				createLlmResponse({
					vendor: "cheftalk_jain",
					slots: [{ mealDate: "2029-11-20", mealSlot: "dinner", items: ["Chicken Biryani"] }],
				}),
				"menu",
				sentAt,
				"Pass1",
			);
			expect(menu).toEqual({
				kind: "menu",
				data: {
					vendor: "cheftalk_regular",
					slots: [{ mealDate: "2026-11-20", mealSlot: "dinner", items: ["Chicken Biryani"] }],
				},
			});

			const ann = parseAndNormalizeExtraction(
				createLlmResponse({
					announcements: [
						{
							announcementType: "dish_update",
							mealDate: "2029-11-20",
							mealSlot: null,
							vendor: null,
							details: { changeType: "addition", addedItem: "Payasam" },
						},
					],
				}),
				"announcement",
				sentAt,
				"Pass1",
			);
			expect(ann).toEqual({
				kind: "announcement",
				data: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-20",
						mealSlot: null,
						vendor: null,
						details: { changeType: "addition", addedItem: "Payasam" },
					},
				],
			});
		});

		it("rejects malformed extraction shapes with Zod field diagnostics", () => {
			expect(() =>
				parseAndNormalizeExtraction(
					createLlmResponse({ vendor: "unknown", slots: [] }),
					"menu",
					sentAt,
					"Pass1",
				),
			).toThrow(/Pass1: vendor:/);

			expect(() =>
				parseAndNormalizeExtraction(
					createLlmResponse({
						announcements: [
							{
								announcementType: "dish_update",
								mealDate: "2026-11-20",
								mealSlot: null,
								vendor: null,
								details: { dishName: "X" },
							},
						],
					}),
					"announcement",
					sentAt,
					"Pass1",
				),
			).toThrow(/Pass1:/);
		});

		it("serializes ExtractedPayload to prompt wire shape", () => {
			const menuData = {
				vendor: "tcb" as const,
				slots: [{ mealDate: "2026-11-20", mealSlot: "lunch" as const, items: ["Rice"] }],
			};
			expect(toWireExtraction({ kind: "menu", data: menuData })).toEqual(menuData);

			const annData = [
				{
					announcementType: "dish_update" as const,
					mealDate: "2026-11-20",
					mealSlot: null,
					vendor: null,
					details: { changeType: "addition" as const, addedItem: "Payasam" },
				},
			];
			expect(toWireExtraction({ kind: "announcement", data: annData })).toEqual({
				announcements: annData,
			});
		});
	});
});
