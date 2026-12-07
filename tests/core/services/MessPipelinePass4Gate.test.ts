import { describe, expect, it } from "vitest";
import { MessPipelinePass4Gate } from "../../../src/core/services/MessPipelinePass4Gate";
import type { MessInboxJob, TextMessInboxJob } from "../../../src/core/entities/MessInboxJob";
import { createPipelineContext } from "../../../src/core/services/PipelineContext";
import type { MealSlot } from "../../../src/core/entities/MessMeal";

function createJob(overrides: Partial<TextMessInboxJob> = {}): MessInboxJob {
	return {
		id: "wamid-test-pass4-1",
		messageType: "text",
		textBody: "Mess update",
		sentAt: new Date("2026-11-20T10:00:00Z"),
		attemptCount: 1,
		...overrides,
	};
}

function generateSlots(count: number, baseDateStr = "2026-11-20") {
	const slots: { mealDate: string; mealSlot: MealSlot; items: string[] }[] = [];
	const mealSlots: MealSlot[] = ["breakfast", "lunch", "dinner"];
	for (let i = 0; i < count; i++) {
		const dayOffset = Math.floor(i / 3);
		const slotType = mealSlots[i % 3]!;
		const dateObj = new Date(`${baseDateStr}T00:00:00.000Z`);
		dateObj.setUTCDate(dateObj.getUTCDate() + dayOffset);
		const mealDate = dateObj.toISOString().slice(0, 10);
		slots.push({
			mealDate,
			mealSlot: slotType,
			items: ["Poha", "Tea", "Sambhar"],
		});
	}
	return slots;
}

describe("MessPipelinePass4Gate", () => {
	const gate = new MessPipelinePass4Gate();

	describe("Unsupported Classification Fast-Exit", () => {
		it("fast-exits when classification is unsupported without evaluating or throwing", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "unsupported";
			ctx.extractedMenu = null;
			ctx.extractedAnnouncements = null;

			expect(() => gate.execute(ctx)).not.toThrow();
		});

		it("throws when classification is invalid or missing", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = null;

			expect(() => gate.execute(ctx)).toThrow(/Unsupported or missing classification/);
		});
	});

	describe("Menu Route Validation", () => {
		it("admits 1-slot, 3-slot, 9-slot, and 21-slot menus cleanly", () => {
			for (const count of [1, 3, 9, 21]) {
				const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
				ctx.classification = "menu";
				ctx.extractedMenu = {
					vendor: "cheftalk_jain",
					slots: generateSlots(count, "2026-11-20"),
				};

				expect(() => gate.execute(ctx)).not.toThrow();
				expect(ctx.extractedMenu.slots).toHaveLength(count);
				expect(ctx.extractedMenu.vendor).toBe("cheftalk_jain");
			}
		});

		it("throws error when extractedMenu is missing or null", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "menu";
			ctx.extractedMenu = null;

			expect(() => gate.execute(ctx)).toThrow(/Missing extracted menu/);
		});

		it("throws error when menu slots array is empty", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "tcb",
				slots: [],
			};

			expect(() => gate.execute(ctx)).toThrow(/at least one meal slot/);
		});

		it("throws error when a slot contains empty items array", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "tcb",
				slots: [
					{
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						items: [],
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow(/at least one dish item/);
		});

		it("throws error when a dish item is empty or only whitespace", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "tcb",
				slots: [
					{
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						items: ["Dal Tadka", "   "],
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow(/non-empty strings/);
		});

		it("throws error when mealDate is earlier than sentAt - 7 days", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [
					{
						mealDate: "2026-11-12", // 8 days earlier
						mealSlot: "lunch",
						items: ["Dal", "Roti"],
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow(/outside \[-7, \+14\] days/);
		});

		it("throws error when mealDate is later than sentAt + 14 days", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [
					{
						mealDate: "2026-12-05", // 15 days later
						mealSlot: "lunch",
						items: ["Dal", "Roti"],
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow(/outside \[-7, \+14\] days/);
		});

		it("admits boundary dates [-7 days, +14 days] exactly", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [
					{
						mealDate: "2026-11-13", // exactly -7 days
						mealSlot: "breakfast",
						items: ["Poha"],
					},
					{
						mealDate: "2026-12-04", // exactly +14 days
						mealSlot: "dinner",
						items: ["Roti", "Paneer"],
					},
				],
			};

			expect(() => gate.execute(ctx)).not.toThrow();
		});

		it("forces vendor to cheftalk_regular when any slot contains non-veg dishes", () => {
			const nonVegDishes = [
				"Boiled Egg",
				"Egg Bhurji",
				"Chicken Biryani",
				"Fish Fry",
				"Mutton Curry",
				"Masala Omelette",
				"Egg Omelet",
				"Prawn Masala",
				"Mutton Keema",
			];

			for (const dish of nonVegDishes) {
				const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
				ctx.classification = "menu";
				ctx.extractedMenu = {
					vendor: "cheftalk_jain",
					slots: [
						{
							mealDate: "2026-11-20",
							mealSlot: "lunch",
							items: ["Dal Fry", dish, "Jeera Rice"],
						},
					],
				};

				gate.execute(ctx);
				expect(ctx.extractedMenu.vendor).toBe("cheftalk_regular");
			}
		});

		it("does not override vendor for veg dishes with substrings like eggplant", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_jain",
				slots: [
					{
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						items: ["Eggplant Bharta", "Paneer Lababdar", "Tandoori Roti"],
					},
				],
			};

			gate.execute(ctx);
			expect(ctx.extractedMenu.vendor).toBe("cheftalk_jain");
		});

		it("preserves tcb vendor when non-veg dishes are present", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "tcb",
				slots: [
					{
						mealDate: "2026-11-20",
						mealSlot: "breakfast",
						items: ["Poha", "Boiled Eggs", "Chicken Sausage"],
					},
				],
			};

			gate.execute(ctx);
			expect(ctx.extractedMenu.vendor).toBe("tcb");
		});

		it("normalizes dish item casing and punctuation spacing into consistent Title Case", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "menu";
			ctx.extractedMenu = {
				vendor: "cheftalk_regular",
				slots: [
					{
						mealDate: "2026-11-20",
						mealSlot: "breakfast",
						items: [
							"POORI",
							"VADA PAV (2PCS )",
							"EGG CURRY(1PCS)",
							"UPMA (LIMITED)",
							"  tea / coffee  ",
							"Chef's Special",
						],
					},
				],
			};

			gate.execute(ctx);
			expect(ctx.extractedMenu.slots[0]?.items).toEqual([
				"Poori",
				"Vada Pav (2pcs)",
				"Egg Curry (1pcs)",
				"Upma (Limited)",
				"Tea / Coffee",
				"Chef's Special",
			]);
		});
	});

	describe("Announcement Route Validation", () => {
		it("throws when extractedAnnouncements is missing or empty", () => {
			const ctx = createPipelineContext(createJob());
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = null;

			expect(() => gate.execute(ctx)).toThrow(/Missing or empty extracted announcements/);

			ctx.extractedAnnouncements = { announcements: [] };
			expect(() => gate.execute(ctx)).toThrow(/Missing or empty extracted announcements/);
		});

		it("validates location_split announcement", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							hostelBatches: ["2028", "2029 A"],
							collegeBatches: ["2027"],
							note: "Split lunch batches",
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).not.toThrow();
		});

		it("expands compound batch tokens in location_split and rejects unknown batches", () => {
			const validCtx = createPipelineContext(
				createJob({ sentAt: new Date("2026-12-04T10:00:00Z") }),
			);
			validCtx.classification = "announcement";
			validCtx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-12-04",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["ALL_OTHER_BATCHES"],
							collegeBatches: ["2030", "2029 A,C"],
							note: null,
						},
					},
				],
			};

			gate.execute(validCtx);
			expect(validCtx.extractedAnnouncements.announcements[0]?.details).toEqual({
				hostelBatches: ["ALL_OTHER_BATCHES"],
				collegeBatches: ["2030", "2029 A", "2029 C"],
				note: null,
			});

			const invalidCtx = createPipelineContext(
				createJob({ sentAt: new Date("2026-12-04T10:00:00Z") }),
			);
			invalidCtx.classification = "announcement";
			invalidCtx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-12-04",
						mealSlot: "lunch",
						vendor: null,
						details: {
							hostelBatches: ["2028 D"],
							collegeBatches: ["ALL_OTHER_BATCHES"],
							note: null,
						},
					},
				],
			};

			expect(() => gate.execute(invalidCtx)).toThrow(/Invalid batch token: "2028 D"/);
		});

		it("rejects invalid location_split announcement with no batches", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "location_split",
						mealDate: "2026-11-20",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							hostelBatches: [],
							collegeBatches: [],
							note: null,
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow();
		});

		it("validates timing_adjustment announcement", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "timing_adjustment",
						mealDate: "2026-11-20",
						mealSlot: "breakfast",
						vendor: null,
						details: {
							opensAt: "07:30",
							closesAt: "09:30",
							reason: "Exam morning schedule",
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).not.toThrow();
		});

		it("rejects invalid timing_adjustment when closesAt is earlier than opensAt", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "timing_adjustment",
						mealDate: "2026-11-20",
						mealSlot: "breakfast",
						vendor: null,
						details: {
							opensAt: "10:00",
							closesAt: "09:00",
							reason: null,
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow();
		});

		it("validates dish_update replacement announcement", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-20",
						mealSlot: "dinner",
						vendor: "tcb",
						details: {
							changeType: "replacement",
							originalItem: "Aloo Gobi",
							newItem: "Paneer Butter Masala",
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).not.toThrow();
		});

		it("rejects dish_update replacement when items are identical", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "dish_update",
						mealDate: "2026-11-20",
						mealSlot: "dinner",
						vendor: "tcb",
						details: {
							changeType: "replacement",
							originalItem: "Paneer",
							newItem: "paneer",
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow();
		});

		it("synthesizes reciprocal row for single meal_swap announcement", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-11-22",
							swappedWithSlot: "lunch",
							reason: "Special Feast exchange",
						},
					},
				],
			};

			gate.execute(ctx);

			expect(ctx.extractedAnnouncements.announcements).toHaveLength(2);

			const [row1, row2] = ctx.extractedAnnouncements.announcements;
			expect(row1?.mealDate).toBe("2026-11-21");
			expect(row1?.mealSlot).toBe("lunch");
			expect(row1?.vendor).toBe("cheftalk_regular");
			expect((row1?.details as { swappedWithDate: string }).swappedWithDate).toBe("2026-11-22");

			expect(row2?.announcementType).toBe("meal_swap");
			expect(row2?.mealDate).toBe("2026-11-22");
			expect(row2?.mealSlot).toBe("lunch");
			expect(row2?.vendor).toBe("cheftalk_regular");
			expect((row2?.details as { swappedWithDate: string }).swappedWithDate).toBe("2026-11-21");
			expect((row2?.details as { swappedWithSlot: string }).swappedWithSlot).toBe("lunch");
			expect((row2?.details as { reason: string }).reason).toBe("Special Feast exchange");
		});

		it("does not synthesize additional row if both reciprocal rows already present", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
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
			};

			gate.execute(ctx);
			expect(ctx.extractedAnnouncements.announcements).toHaveLength(2);
		});

		it("throws error if meal_swap swappedWithDate is outside temporal bounds", () => {
			const ctx = createPipelineContext(createJob({ sentAt: new Date("2026-11-20T10:00:00Z") }));
			ctx.classification = "announcement";
			ctx.extractedAnnouncements = {
				announcements: [
					{
						announcementType: "meal_swap",
						mealDate: "2026-11-21",
						mealSlot: "lunch",
						vendor: "cheftalk_regular",
						details: {
							swappedWithDate: "2026-12-10", // 20 days later (beyond +14)
							swappedWithSlot: "lunch",
							reason: null,
						},
					},
				],
			};

			expect(() => gate.execute(ctx)).toThrow(/outside \[-7, \+14\] days/);
		});
	});
});
