import { describe, expect, it } from "vitest";
import {
	getNextUpcomingMealSlot,
	isMealEnded,
	type MealSlot,
} from "../../../src/core/entities/MessMeal";

describe("MessMeal", () => {
	describe("isMealEnded", () => {
		const cutoffCases: ReadonlyArray<{
			readonly label: string;
			readonly mealDate: string;
			readonly mealSlot: MealSlot;
			readonly utcNow: string;
			readonly expected: boolean;
		}> = [
			{
				label: "past calendar date",
				mealDate: "2026-10-07",
				mealSlot: "dinner",
				utcNow: "2026-10-08T09:01:00Z", // 14:31 IST
				expected: true,
			},
			{
				label: "future calendar date",
				mealDate: "2026-10-09",
				mealSlot: "breakfast",
				utcNow: "2026-10-08T09:01:00Z", // 14:31 IST
				expected: false,
			},
			{
				label: "exact breakfast cutoff (09:30 IST)",
				mealDate: "2026-10-08",
				mealSlot: "breakfast",
				utcNow: "2026-10-08T04:00:00Z",
				expected: false,
			},
			{
				label: "1 minute after breakfast cutoff (09:31 IST)",
				mealDate: "2026-10-08",
				mealSlot: "breakfast",
				utcNow: "2026-10-08T04:01:00Z",
				expected: true,
			},
			{
				label: "exact lunch cutoff (14:30 IST)",
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				utcNow: "2026-10-08T09:00:00Z",
				expected: false,
			},
			{
				label: "1 minute after lunch cutoff (14:31 IST)",
				mealDate: "2026-10-08",
				mealSlot: "lunch",
				utcNow: "2026-10-08T09:01:00Z",
				expected: true,
			},
			{
				label: "exact dinner cutoff (21:30 IST)",
				mealDate: "2026-10-08",
				mealSlot: "dinner",
				utcNow: "2026-10-08T16:00:00Z",
				expected: false,
			},
			{
				label: "1 minute after dinner cutoff (21:31 IST)",
				mealDate: "2026-10-08",
				mealSlot: "dinner",
				utcNow: "2026-10-08T16:01:00Z",
				expected: true,
			},
		];
		it.each(cutoffCases)(
			"returns $expected for $label",
			({ mealDate, mealSlot, utcNow, expected }) => {
				expect(isMealEnded(mealDate, mealSlot, new Date(utcNow))).toBe(expected);
			},
		);

		const invalidMealDates = ["2026-02-29", "not-a-date"];
		it.each(invalidMealDates)("throws RangeError for invalid mealDate %s", (mealDate) => {
			expect(() => isMealEnded(mealDate, "lunch", new Date("2026-10-08T09:00:00Z"))).toThrow(
				RangeError,
			);
		});

		it("throws RangeError for an Invalid Date", () => {
			expect(() => isMealEnded("2026-10-08", "lunch", new Date("invalid"))).toThrow(RangeError);
		});
	});

	describe("getNextUpcomingMealSlot", () => {
		const slotCases: ReadonlyArray<{
			readonly label: string;
			readonly utcNow: string;
			readonly expectedDate: string;
			readonly expectedSlot: MealSlot;
		}> = [
			{
				label: "at breakfast cutoff (09:30 IST)",
				utcNow: "2026-10-08T04:00:00Z",
				expectedDate: "2026-10-08",
				expectedSlot: "breakfast",
			},
			{
				label: "just after breakfast cutoff (09:31 IST)",
				utcNow: "2026-10-08T04:01:00Z",
				expectedDate: "2026-10-08",
				expectedSlot: "lunch",
			},
			{
				label: "at lunch cutoff (14:30 IST)",
				utcNow: "2026-10-08T09:00:00Z",
				expectedDate: "2026-10-08",
				expectedSlot: "lunch",
			},
			{
				label: "just after lunch cutoff (14:31 IST)",
				utcNow: "2026-10-08T09:01:00Z",
				expectedDate: "2026-10-08",
				expectedSlot: "dinner",
			},
			{
				label: "at dinner cutoff (21:30 IST)",
				utcNow: "2026-10-08T16:00:00Z",
				expectedDate: "2026-10-08",
				expectedSlot: "dinner",
			},
			{
				label: "just after dinner cutoff (21:31 IST -> tomorrow breakfast)",
				utcNow: "2026-10-08T16:01:00Z",
				expectedDate: "2026-10-09",
				expectedSlot: "breakfast",
			},
		];
		it.each(slotCases)(
			"returns $expectedDate $expectedSlot $label",
			({ utcNow, expectedDate, expectedSlot }) => {
				expect(getNextUpcomingMealSlot(new Date(utcNow))).toEqual({
					mealDate: expectedDate,
					mealSlot: expectedSlot,
				});
			},
		);

		it("throws RangeError for an Invalid Date", () => {
			expect(() => getNextUpcomingMealSlot(new Date("invalid"))).toThrow(RangeError);
		});
	});
});
