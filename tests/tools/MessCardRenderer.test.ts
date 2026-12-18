import { describe, it, expect } from "vitest";
import {
	renderEmptyNotice,
	renderMultiVendorSlotDigest,
	renderSingleVendorFullDayDigest,
	renderSingleVendorSlotDetail,
} from "../../src/tools/MessCardRenderer";
import type { MessMeal, ResolvedMealInfo } from "../../src/core/entities/MessMeal";

const OCT_7_NOON_IST = new Date("2026-10-07T06:30:00Z"); // 12:00 PM IST on 2026-10-07
const OCT_7_AFTER_LUNCH_IST = new Date("2026-10-07T10:00:00Z"); // 03:30 PM IST on 2026-10-07

const SAMPLE_LUNCH_MEALS: readonly MessMeal[] = [
	{
		mealDate: "2026-10-07",
		mealSlot: "lunch",
		vendor: "cheftalk_regular",
		items: ["Rajma Masala", "Jeera Rice", "Roti"],
	},
	{
		mealDate: "2026-10-07",
		mealSlot: "lunch",
		vendor: "cheftalk_jain",
		items: ["Yellow Dal", "Jeera Rice", "Roti"],
	},
	{
		mealDate: "2026-10-07",
		mealSlot: "lunch",
		vendor: "tcb",
		items: ["Chole Bhature", "Veg Pulao"],
	},
];

function createInfo(overrides: Partial<ResolvedMealInfo> = {}): ResolvedMealInfo {
	return {
		mealDate: "2026-10-07",
		mealSlot: "lunch",
		meals: SAMPLE_LUNCH_MEALS,
		locationDetail: null,
		timingExtensions: [],
		mealChanges: [],
		...overrides,
	};
}

describe("MessCardRenderer", () => {
	describe("renderMultiVendorSlotDigest", () => {
		it("renders all vendors in canonical order with lunch seating and WhatsApp sanitization", () => {
			const rendered = renderMultiVendorSlotDigest({
				info: createInfo({
					meals: [
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							vendor: "tcb",
							items: ["Chole Bhature", "Gulab Jamun"],
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							vendor: "cheftalk_regular",
							items: ["### Paneer_Butter_Masala", "**Jeera** `Rice` ~Special~"],
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							vendor: "cheftalk_jain",
							items: ["Yellow Dal"],
						},
					],
					locationDetail: {
						mealDate: "2026-10-07",
						mealSlot: "lunch",
						hostelBatches: [],
						collegeBatches: ["ALL_BATCHES"],
						note: null,
					},
				}),
				now: OCT_7_NOON_IST,
			});

			expect(rendered).toBe(
				"🍽️ *Lunch Menu*\n📅 Today, Wednesday, 7th Oct\n\n" +
					"🍛 *Cheftalk:*\n" +
					"• Paneer Butter Masala\n" +
					"• *Jeera* Rice Special\n\n" +
					"🥗 *Cheftalk Jain:*\n" +
					"• Yellow Dal\n\n" +
					"☕ *TCB:*\n" +
					"• Chole Bhature\n" +
					"• Gulab Jamun\n\n" +
					"📍 *Location:* College (All batches)",
			);
		});

		it("marks ended slots and omits location on non-lunch slots", () => {
			const rendered = renderMultiVendorSlotDigest({
				info: createInfo({
					mealSlot: "dinner",
					locationDetail: {
						mealDate: "2026-10-07",
						mealSlot: "lunch",
						hostelBatches: [],
						collegeBatches: ["ALL_BATCHES"],
						note: null,
					},
				}),
				now: OCT_7_AFTER_LUNCH_IST,
			});

			expect(rendered).toContain("🍽️ *Dinner Menu*\n📅 Today, Wednesday, 7th Oct");
			expect(rendered).not.toContain("*(Ended)*");
			expect(rendered).not.toContain("📍 *Location:*");

			const endedLunch = renderMultiVendorSlotDigest({
				info: createInfo({ mealSlot: "lunch" }),
				now: OCT_7_AFTER_LUNCH_IST,
			});
			expect(endedLunch).toContain("🍽️ *Lunch Menu* *(Ended)*\n📅 Today, Wednesday, 7th Oct");
		});
	});

	describe("renderSingleVendorSlotDetail", () => {
		it("renders vendor header, bullets, active updates, timing extensions, and switch tip", () => {
			const rendered = renderSingleVendorSlotDetail({
				info: createInfo({
					mealChanges: [
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: "tcb",
							changeType: "addition",
							affectedItem: "Ice Cream",
							originalItem: null,
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: "cheftalk_regular",
							changeType: "cancellation",
							affectedItem: "Papad",
							originalItem: null,
						},
					],
					timingExtensions: [
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: "tcb",
							extendedTimings: "Extended till 3:00 PM",
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: null,
							extendedTimings: "Extra counter open",
						},
					],
				}),
				vendor: "tcb",
				userDefaultVendor: "cheftalk_regular",
				now: OCT_7_NOON_IST,
			});

			expect(rendered).toBe(
				"🍽️ *TCB Lunch*\n📅 Today, Wednesday, 7th Oct\n" +
					"📢 *Active Updates:* Ice Cream added at TCB\n" +
					"⏰ *Timings:*\n" +
					"• Extended till 3:00 PM (TCB)\n" +
					"• Extra counter open\n\n" +
					"• Chole Bhature\n" +
					"• Veg Pulao\n\n" +
					'_Tip: Say "set default to TCB" to make this your default vendor._',
			);
			expect(rendered).not.toContain("Papad");
		});

		it("omits switch tip when vendor matches userDefaultVendor or is omitted", () => {
			const matching = renderSingleVendorSlotDetail({
				info: createInfo(),
				vendor: "tcb",
				userDefaultVendor: "tcb",
				now: OCT_7_NOON_IST,
			});
			const omitted = renderSingleVendorSlotDetail({
				info: createInfo(),
				vendor: "tcb",
				now: OCT_7_NOON_IST,
			});

			expect(matching).not.toContain("_Tip: Say");
			expect(omitted).not.toContain("_Tip: Say");
		});
	});

	describe("Active Updates & Timing Extensions Formatting", () => {
		it("renders all change types, formats valid ISO dates, and leaves invalid dates intact", () => {
			const rendered = renderSingleVendorSlotDetail({
				info: createInfo({
					mealChanges: [
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: "cheftalk_regular",
							changeType: "replacement",
							affectedItem: "Kadai Paneer",
							originalItem: "Paneer Butter Masala",
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: "cheftalk_regular",
							changeType: "replacement",
							affectedItem: "2026-10-04 Menu",
							originalItem: null,
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: null,
							changeType: "meal_swap",
							affectedItem: "Dinner menu from 2026-10-08",
							originalItem: "Lunch menu",
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: null,
							changeType: "full_replacement",
							affectedItem: "Biryani (ref 2026-02-30)",
							originalItem: null,
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: null,
							changeType: "cancellation",
							affectedItem: "Raita",
							originalItem: null,
						},
					],
				}),
				vendor: "cheftalk_regular",
				now: OCT_7_NOON_IST,
			});

			expect(rendered).toContain(
				"📢 *Active Updates:*\n" +
					"• Kadai Paneer replacing Paneer Butter Masala at Cheftalk\n" +
					"• Sunday, 4th Oct Menu replaced at Cheftalk\n" +
					"• Swapped with Dinner menu from Thursday, 8th Oct\n" +
					"• Biryani (ref 2026-02-30)\n" +
					"• Raita cancelled",
			);
		});

		it("renders concise Gala Dinner full_replacement banner label without listing dishes", () => {
			const rendered = renderMultiVendorSlotDigest({
				info: createInfo({
					mealSlot: "dinner",
					meals: [
						{
							mealDate: "2026-10-07",
							mealSlot: "dinner",
							vendor: "cheftalk_regular",
							items: ["Fruit Juice", "Paneer Maharaja", "Ice Cream"],
						},
					],
					mealChanges: [
						{
							mealDate: "2026-10-07",
							mealSlot: "dinner",
							targetVendor: "cheftalk_regular",
							changeType: "full_replacement",
							affectedItem: "Gala Dinner",
							originalItem: null,
						},
					],
				}),
				now: OCT_7_NOON_IST,
			});

			expect(rendered).toContain("📢 *Active Updates:* Gala Dinner\n");
			expect(rendered).not.toContain("Menu replaced with");
		});

		it("renders single timing extension inline", () => {
			const rendered = renderMultiVendorSlotDigest({
				info: createInfo({
					timingExtensions: [
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							targetVendor: null,
							extendedTimings: "Extended till 11:00 PM",
						},
					],
				}),
				now: OCT_7_NOON_IST,
			});

			expect(rendered).toContain("⏰ *Timings:* Extended till 11:00 PM");
		});
	});

	describe("Seating Location Formatting", () => {
		const locationCases = [
			{
				name: "single college venue with ALL_BATCHES",
				detail: {
					mealDate: "2026-10-07",
					mealSlot: "lunch" as const,
					hostelBatches: [],
					collegeBatches: ["ALL_BATCHES"],
					note: null,
				},
				expected: "📍 *Location:* College (All batches)",
			},
			{
				name: "single hostel venue with batches prefix and note without em dash",
				detail: {
					mealDate: "2026-10-07",
					mealSlot: "lunch" as const,
					hostelBatches: ["Batches 2029", "2030 C"],
					collegeBatches: [],
					note: "Lab block",
				},
				expected: "📍 *Location:* Hostel (2029, 2030 C): Lab block",
			},
			{
				name: "split seating with ALL_OTHER_BATCHES and note",
				detail: {
					mealDate: "2026-10-07",
					mealSlot: "lunch" as const,
					hostelBatches: ["ALL_OTHER_BATCHES"],
					collegeBatches: ["BBA 2025"],
					note: "Basement dining",
				},
				expected:
					"📍 *Location:*\n• *Hostel:* All other batches\n• *College:* BBA 2025\n• *Note:* Basement dining",
			},
			{
				name: "note-only detail",
				detail: {
					mealDate: "2026-10-07",
					mealSlot: "lunch" as const,
					hostelBatches: [],
					collegeBatches: [],
					note: "  Main courtyard  ",
				},
				expected: "📍 *Location:* Main courtyard",
			},
		];

		it.each(locationCases)("renders $name", ({ detail, expected }) => {
			const rendered = renderSingleVendorSlotDetail({
				info: createInfo({ locationDetail: detail }),
				vendor: "tcb",
				now: OCT_7_NOON_IST,
			});
			expect(rendered).toContain(expected);
			expect(rendered).not.toContain("—");
		});

		it("omits location when detail has empty batches and blank note", () => {
			const rendered = renderSingleVendorSlotDetail({
				info: createInfo({
					locationDetail: {
						mealDate: "2026-10-07",
						mealSlot: "lunch",
						hostelBatches: [],
						collegeBatches: [],
						note: "   ",
					},
				}),
				vendor: "tcb",
				now: OCT_7_NOON_IST,
			});

			expect(rendered).not.toContain("📍");
		});
	});

	describe("renderSingleVendorFullDayDigest", () => {
		it("renders all three slots independently with (Ended) tags, missing slot notice, and Lunch Location", () => {
			const afternoonIST = new Date("2026-10-07T07:30:00Z"); // 01:00 PM IST (breakfast ended, lunch active)
			const rendered = renderSingleVendorFullDayDigest({
				info: createInfo({
					mealSlot: null,
					meals: [
						{
							mealDate: "2026-10-07",
							mealSlot: "breakfast",
							vendor: "tcb",
							items: ["Poha", "Tea"],
						},
						{
							mealDate: "2026-10-07",
							mealSlot: "lunch",
							vendor: "tcb",
							items: ["Chole Bhature"],
						},
					],
					locationDetail: {
						mealDate: "2026-10-07",
						mealSlot: "lunch",
						hostelBatches: [],
						collegeBatches: ["ALL_BATCHES"],
						note: null,
					},
				}),
				vendor: "tcb",
				now: afternoonIST,
			});

			expect(rendered).toBe(
				"🍽️ *TCB Full Day Menu*\n📅 Today, Wednesday, 7th Oct\n\n" +
					"🌅 *Breakfast* *(Ended):*\n• Poha\n• Tea\n\n" +
					"🍛 *Lunch:*\n• Chole Bhature\n\n" +
					"🌙 *Dinner:*\n• Not available\n\n" +
					"📍 *Lunch Location:* College (All batches)",
			);
		});
	});

	describe("renderEmptyNotice", () => {
		const refNow = new Date("2026-11-08T12:00:00.000Z");

		it("formats notices for general, vendor-only, and vendor+slot queries", () => {
			expect(renderEmptyNotice({ mealDate: "2026-11-08", now: refNow })).toBe(
				"ℹ️ No menu data is currently loaded for the mess on Today, Sunday, 8th Nov.",
			);
			expect(
				renderEmptyNotice({ mealDate: "2026-11-08", vendor: "cheftalk_regular", now: refNow }),
			).toBe("ℹ️ No menu data is currently loaded for Cheftalk on Today, Sunday, 8th Nov.");
			expect(
				renderEmptyNotice({
					mealDate: "2026-11-13",
					vendor: "tcb",
					mealSlot: "lunch",
					now: refNow,
				}),
			).toBe("ℹ️ No menu data is currently loaded for TCB lunch on Friday, 13th Nov.");
		});

		it("filters active updates by vendor and appends banner to empty notice", () => {
			const notice = renderEmptyNotice({
				mealDate: "2026-11-13",
				vendor: "cheftalk_regular",
				mealSlot: "lunch",
				now: refNow,
				activeUpdates: [
					{
						mealDate: "2026-11-13",
						mealSlot: "lunch",
						targetVendor: null,
						changeType: "meal_swap",
						affectedItem: "Dinner menu from 2026-11-14",
						originalItem: "Lunch menu",
					},
					{
						mealDate: "2026-11-13",
						mealSlot: "lunch",
						targetVendor: "tcb",
						changeType: "addition",
						affectedItem: "Sweet Curd",
						originalItem: null,
					},
				],
			});

			expect(notice).toBe(
				"ℹ️ No menu data is currently loaded for Cheftalk lunch on Friday, 13th Nov.\n\n" +
					"📢 *Active Updates:* Swapped with Dinner menu from Saturday, 14th Nov",
			);
			expect(notice).not.toContain("Sweet Curd");
		});
	});
});
