import { describe, expect, it } from "vitest";
import {
	parseDishUpdatePayload,
	parseLocationSplitPayload,
	parseMealSwapPayload,
	parseTimingAdjustmentPayload,
} from "../../../src/core/entities/MessAnnouncement";
import { ALL_BATCHES_TOKEN } from "../../../src/core/utils/BatchTokens";

describe("MessAnnouncement Payload Parsers", () => {
	describe("parseLocationSplitPayload", () => {
		const validLocationSplits = [
			{
				label: "both venues with normalized batches and trimmed note",
				input: {
					hostelBatches: ["Batch 2023", "2028 A"],
					collegeBatches: ["2029", "2030"],
					note: "  Due to auditorium event  ",
				},
				expected: {
					hostelBatches: ["2027", "2028 A"],
					collegeBatches: ["2029", "2030"],
					note: "Due to auditorium event",
				},
			},
			{
				label: "hostel-only ALL_BATCHES with null note",
				input: {
					hostelBatches: [ALL_BATCHES_TOKEN],
					collegeBatches: [],
					note: null,
				},
				expected: {
					hostelBatches: [ALL_BATCHES_TOKEN],
					collegeBatches: [],
					note: null,
				},
			},
			{
				label: "college-only venue with omitted note",
				input: {
					hostelBatches: [],
					collegeBatches: [ALL_BATCHES_TOKEN],
				},
				expected: {
					hostelBatches: [],
					collegeBatches: [ALL_BATCHES_TOKEN],
					note: null,
				},
			},
		];
		it.each(validLocationSplits)("parses $label", ({ input, expected }) => {
			expect(parseLocationSplitPayload(input)).toEqual(expected);
		});

		const invalidLocationSplits: ReadonlyArray<{
			readonly label: string;
			readonly input: unknown;
			readonly expectedError?: string;
		}> = [
			{
				label: "both venues empty",
				input: { hostelBatches: [], collegeBatches: [] },
				expectedError: "At least one venue must contain batch assignments",
			},
			{
				label: "ALL_BATCHES in both venues",
				input: { hostelBatches: [ALL_BATCHES_TOKEN], collegeBatches: [ALL_BATCHES_TOKEN] },
				expectedError: "Cannot allocate ALL_BATCHES to both hostel and college simultaneously",
			},
			{
				label: "whitespace-only note",
				input: { hostelBatches: ["2027"], collegeBatches: [], note: "   " },
			},
		];
		it.each(invalidLocationSplits)("rejects $label", ({ input, expectedError }) => {
			expect(() => parseLocationSplitPayload(input)).toThrow(expectedError);
		});
	});

	describe("parseTimingAdjustmentPayload", () => {
		const validTimings = [
			{
				label: "both opensAt and closesAt with reason",
				input: { opensAt: "12:30", closesAt: "15:00", reason: "Rain delay" },
				expected: { opensAt: "12:30", closesAt: "15:00", reason: "Rain delay" },
			},
			{
				label: "opensAt only with omitted reason",
				input: { opensAt: "13:00", closesAt: null },
				expected: { opensAt: "13:00", closesAt: null, reason: null },
			},
			{
				label: "closesAt only with undefined opensAt",
				input: { opensAt: undefined, closesAt: "22:30", reason: null },
				expected: { opensAt: null, closesAt: "22:30", reason: null },
			},
		];
		it.each(validTimings)("parses $label", ({ input, expected }) => {
			expect(parseTimingAdjustmentPayload(input)).toEqual(expected);
		});

		const invalidTimings: ReadonlyArray<{
			readonly label: string;
			readonly input: unknown;
			readonly expectedError: string;
		}> = [
			{
				label: "both opensAt and closesAt null",
				input: { opensAt: null, closesAt: null },
				expectedError: "At least one of opensAt or closesAt must be specified",
			},
			{
				label: "closesAt before opensAt",
				input: { opensAt: "15:00", closesAt: "12:30" },
				expectedError: "closesAt must be chronologically after opensAt",
			},
			{
				label: "closesAt equal to opensAt",
				input: { opensAt: "12:30", closesAt: "12:30" },
				expectedError: "closesAt must be chronologically after opensAt",
			},
			{
				label: "invalid hour 25:00",
				input: { opensAt: "25:00", closesAt: null },
				expectedError: "Invalid time format (expected HH:mm)",
			},
			{
				label: "unpadded hour 9:30",
				input: { opensAt: null, closesAt: "9:30" },
				expectedError: "Invalid time format (expected HH:mm)",
			},
		];
		it.each(invalidTimings)("rejects $label", ({ input, expectedError }) => {
			expect(() => parseTimingAdjustmentPayload(input)).toThrow(expectedError);
		});
	});

	describe("parseDishUpdatePayload", () => {
		const validUpdates = [
			{
				input: { changeType: "replacement", originalItem: " Aloo Gobi ", newItem: "Bhindi Masala" },
				expected: {
					changeType: "replacement",
					originalItem: "Aloo Gobi",
					newItem: "Bhindi Masala",
				},
			},
			{
				input: { changeType: "addition", addedItem: "Ice Cream" },
				expected: { changeType: "addition", addedItem: "Ice Cream" },
			},
			{
				input: { changeType: "cancellation", cancelledItem: "Gulab Jamun" },
				expected: { changeType: "cancellation", cancelledItem: "Gulab Jamun" },
			},
			{
				input: { changeType: "full_replacement", items: ["  Pav Bhaji ", "Pulao"] },
				expected: { changeType: "full_replacement", items: ["Pav Bhaji", "Pulao"], reason: null },
			},
			{
				input: {
					changeType: "full_replacement",
					items: ["Paneer Maharaja"],
					reason: "  Gala Dinner ",
				},
				expected: {
					changeType: "full_replacement",
					items: ["Paneer Maharaja"],
					reason: "Gala Dinner",
				},
			},
		];
		it.each(validUpdates)("parses $expected.changeType", ({ input, expected }) => {
			expect(parseDishUpdatePayload(input)).toEqual(expected);
		});

		const invalidUpdates: ReadonlyArray<{
			readonly label: string;
			readonly input: unknown;
			readonly expectedError?: string;
		}> = [
			{
				label: "case-insensitive identical replacement",
				input: { changeType: "replacement", originalItem: "Paneer", newItem: "paneer" },
				expectedError: "New item cannot be identical to original item",
			},
			{
				label: "empty full_replacement items",
				input: { changeType: "full_replacement", items: [] },
				expectedError: "Full replacement must have at least one dish",
			},
			{
				label: "blank entry in full_replacement items",
				input: { changeType: "full_replacement", items: ["Pav Bhaji", "  "] },
			},
		];
		it.each(invalidUpdates)("rejects $label", ({ input, expectedError }) => {
			expect(() => parseDishUpdatePayload(input)).toThrow(expectedError);
		});
	});

	describe("parseMealSwapPayload", () => {
		const validSwaps = [
			{
				label: "meal_swap with reason",
				input: {
					swappedWithDate: "2026-11-21",
					swappedWithSlot: "dinner",
					reason: "Festival special",
				},
				expected: {
					swappedWithDate: "2026-11-21",
					swappedWithSlot: "dinner",
					reason: "Festival special",
				},
			},
			{
				label: "meal_swap without reason",
				input: { swappedWithDate: "2026-11-22", swappedWithSlot: "breakfast" },
				expected: { swappedWithDate: "2026-11-22", swappedWithSlot: "breakfast", reason: null },
			},
		];
		it.each(validSwaps)("parses $label", ({ input, expected }) => {
			expect(parseMealSwapPayload(input)).toEqual(expected);
		});

		it("rejects impossible calendar date", () => {
			expect(() =>
				parseMealSwapPayload({ swappedWithDate: "2026-02-29", swappedWithSlot: "dinner" }),
			).toThrow("swappedWithDate must be a valid YYYY-MM-DD date");
		});
	});
});
