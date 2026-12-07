import { describe, expect, it } from "vitest";
import {
	daysBetweenISODates,
	formatISTCompactTimestamp,
	formatISTLocaleTimestamp,
	formatNaturalDate,
	getISTISODate,
	getISTMinutesSinceMidnight,
	isValidISODate,
	shiftISODate,
} from "../../../src/core/utils/Temporal";

describe("Temporal", () => {
	describe("getISTISODate", () => {
		const validCases = [
			{ label: "same UTC/IST day", utc: "2026-10-12T09:00:00.000Z", expected: "2026-10-12" },
			{
				label: "zero-padded month and day",
				utc: "2026-03-05T00:00:00.000Z",
				expected: "2026-03-05",
			},
			{
				label: "zero-padded 4-digit year",
				utc: "0099-01-01T00:00:00.000Z",
				expected: "0099-01-01",
			},
			{ label: "UTC-to-IST day rollover", utc: "2026-10-12T20:00:00.000Z", expected: "2026-10-13" },
			{
				label: "UTC-to-IST year rollover",
				utc: "2026-12-31T20:00:00.000Z",
				expected: "2027-01-01",
			},
		];
		it.each(validCases)("formats $label ($utc -> $expected)", ({ utc, expected }) => {
			expect(getISTISODate(new Date(utc))).toBe(expected);
		});

		const invalidCases = [
			{ label: "Invalid Date", input: new Date("invalid") },
			{ label: "year above 9999", input: new Date("+010000-01-01T00:00:00.000Z") },
			{ label: "negative year", input: new Date("-000001-12-31T00:00:00.000Z") },
		];
		it.each(invalidCases)("throws RangeError for $label", ({ input }) => {
			expect(() => getISTISODate(input)).toThrow(RangeError);
		});
	});

	describe("getISTMinutesSinceMidnight", () => {
		const minuteCases = [
			{ label: "afternoon (14:30 IST)", utc: "2026-10-12T09:00:00.000Z", expected: 870 },
			{ label: "just after midnight (00:05 IST)", utc: "2026-10-12T18:35:00.000Z", expected: 5 },
		];
		it.each(minuteCases)("computes $expected minutes for $label", ({ utc, expected }) => {
			expect(getISTMinutesSinceMidnight(new Date(utc))).toBe(expected);
		});

		it("throws RangeError for an Invalid Date", () => {
			expect(() => getISTMinutesSinceMidnight(new Date("invalid"))).toThrow(RangeError);
		});
	});

	describe("formatISTCompactTimestamp", () => {
		const validCases = [
			{
				label: "standard afternoon time",
				utc: "2026-10-30T07:19:00.000Z",
				expected: "2026-10-30 12:49 IST",
			},
			{
				label: "zero-padded month, day, hour, minute",
				utc: "2026-05-04T03:05:00.000Z",
				expected: "2026-05-04 08:35 IST",
			},
			{
				label: "UTC-to-IST day and year rollover",
				utc: "2026-12-31T20:00:00.000Z",
				expected: "2027-01-01 01:30 IST",
			},
		];
		it.each(validCases)("formats $label as '$expected'", ({ utc, expected }) => {
			expect(formatISTCompactTimestamp(new Date(utc))).toBe(expected);
		});

		it("throws RangeError for an Invalid Date", () => {
			expect(() => formatISTCompactTimestamp(new Date("invalid"))).toThrow(RangeError);
		});
	});

	describe("formatISTLocaleTimestamp", () => {
		it("formats a UTC date in IST English prose", () => {
			const result = formatISTLocaleTimestamp(new Date("2026-10-12T09:00:00.000Z")); // 14:30 IST
			expect(result).toContain("Monday");
			expect(result).toContain("12");
			expect(result).toContain("October");
			expect(result).toContain("2026");
			expect(result).toContain("2:30:00");
		});

		it("rolls over to the next IST day across the UTC boundary", () => {
			const result = formatISTLocaleTimestamp(new Date("2026-10-12T20:00:00.000Z")); // 01:30 IST on 13th
			expect(result).toContain("Tuesday");
			expect(result).toContain("13");
			expect(result).toContain("October");
			expect(result).toContain("2026");
			expect(result).toContain("1:30:00");
		});

		it("throws RangeError for an Invalid Date", () => {
			expect(() => formatISTLocaleTimestamp(new Date("invalid"))).toThrow(RangeError);
		});
	});

	describe("isValidISODate", () => {
		const validDates = [
			"2026-11-01",
			// Guards against Date.UTC(0, 1, 29), which maps year 0 to 1900 (non-leap) and rejects Feb 29.
			"0000-02-29",
		];
		it.each(validDates)("accepts valid ISO date %s", (value) => {
			expect(isValidISODate(value)).toBe(true);
		});

		const invalidDates = [
			"2026-02-29",
			"2026-11-31",
			"2026-00-01",
			"2026-13-01",
			"2026-01-00",
			"2026-1-01",
			"2026-01-1",
			"2026-11-01T00:00:00Z",
			" 2026-11-01",
			"nonsense",
		];
		it.each(invalidDates)("rejects invalid ISO date %s", (value) => {
			expect(isValidISODate(value)).toBe(false);
		});
	});

	describe("shiftISODate", () => {
		const validShifts = [
			{ value: "2026-12-31", days: 1, expected: "2027-01-01" },
			{ value: "2026-03-01", days: -1, expected: "2026-02-28" },
			{ value: "2026-11-01", days: 0, expected: "2026-11-01" },
			{ value: "0099-12-31", days: 1, expected: "0100-01-01" },
		];
		it.each(validShifts)(
			"shifts $value by $days days to $expected",
			({ value, days, expected }) => {
				expect(shiftISODate(value, days)).toBe(expected);
			},
		);

		const invalidInputs = [
			{ label: "invalid ISO date", value: "2026-02-29", days: 1 },
			{ label: "fractional day offset", value: "2026-11-01", days: 0.5 },
			{ label: "NaN day offset", value: "2026-11-01", days: Number.NaN },
			{ label: "Infinity day offset", value: "2026-11-01", days: Number.POSITIVE_INFINITY },
			{ label: "upper 4-digit year overflow", value: "9999-12-31", days: 1 },
			{ label: "lower 4-digit year underflow", value: "0000-01-01", days: -1 },
			{ label: "JS Date max range overflow", value: "2026-11-01", days: 100_000_000_000 },
		];
		it.each(invalidInputs)("throws RangeError for $label", ({ value, days }) => {
			expect(() => shiftISODate(value, days)).toThrow(RangeError);
		});
	});

	describe("daysBetweenISODates", () => {
		const validRanges = [
			{ from: "2026-11-01", to: "2026-11-01", expected: 0 },
			{ from: "2026-11-01", to: "2026-11-02", expected: 1 },
			{ from: "2026-11-02", to: "2026-11-01", expected: -1 },
		];
		it.each(validRanges)("counts days from $from to $to as $expected", ({ from, to, expected }) => {
			expect(daysBetweenISODates(from, to)).toBe(expected);
		});

		const invalidRanges = [
			{ from: "2026-02-29", to: "2026-03-01" },
			{ from: "2026-03-01", to: "2026-02-29" },
		];
		it.each(invalidRanges)("throws RangeError for invalid range $from to $to", ({ from, to }) => {
			expect(() => daysBetweenISODates(from, to)).toThrow(RangeError);
		});
	});

	describe("formatNaturalDate", () => {
		const refNow = new Date("2026-11-08T12:00:00.000Z"); // 2026-11-08 (Sunday) IST

		const relativeCases = [
			{ isoDate: "2026-11-08", expected: "Today, Sunday, 8th Nov" },
			{ isoDate: "2026-11-09", expected: "Tomorrow, Monday, 9th Nov" },
			{ isoDate: "2026-11-07", expected: "Yesterday, Saturday, 7th Nov" },
			{ isoDate: "2026-11-13", expected: "Friday, 13th Nov" },
		];
		it.each(relativeCases)(
			"formats $isoDate relative to 2026-11-08 IST as '$expected'",
			({ isoDate, expected }) => {
				expect(formatNaturalDate(isoDate, refNow)).toBe(expected);
			},
		);

		it("uses the IST date, not the UTC date, to decide the relative prefix", () => {
			const lateUtc = new Date("2026-11-07T20:00:00.000Z"); // 01:30 IST on 2026-11-08
			expect(formatNaturalDate("2026-11-08", lateUtc)).toBe("Today, Sunday, 8th Nov");
		});

		const ordinalCases = [
			{ isoDate: "2026-10-01", expected: "Thursday, 1st Oct" },
			{ isoDate: "2026-10-02", expected: "Friday, 2nd Oct" },
			{ isoDate: "2026-10-03", expected: "Saturday, 3rd Oct" },
			{ isoDate: "2026-10-04", expected: "Sunday, 4th Oct" },
			{ isoDate: "2026-10-11", expected: "Sunday, 11th Oct" },
			{ isoDate: "2026-10-12", expected: "Monday, 12th Oct" },
			{ isoDate: "2026-10-13", expected: "Tuesday, 13th Oct" },
			{ isoDate: "2026-10-21", expected: "Wednesday, 21st Oct" },
			{ isoDate: "2026-10-22", expected: "Thursday, 22nd Oct" },
			{ isoDate: "2026-10-23", expected: "Friday, 23rd Oct" },
			{ isoDate: "2026-10-31", expected: "Saturday, 31st Oct" },
		];
		it.each(ordinalCases)(
			"formats ordinal day for $isoDate as '$expected'",
			({ isoDate, expected }) => {
				expect(formatNaturalDate(isoDate, refNow)).toBe(expected);
			},
		);

		const noRelativeCases = [
			{ label: "now omitted", now: undefined },
			{ label: "now explicitly null", now: null },
		];
		it.each(noRelativeCases)("omits the relative prefix when $label", ({ now }) => {
			expect(formatNaturalDate("2026-11-08", now)).toBe("Sunday, 8th Nov");
		});

		it("throws RangeError for an invalid ISO date", () => {
			expect(() => formatNaturalDate("2026-02-29", refNow)).toThrow(RangeError);
		});

		it("throws RangeError for an Invalid Date as now", () => {
			expect(() => formatNaturalDate("2026-11-08", new Date("invalid"))).toThrow(RangeError);
		});
	});
});
