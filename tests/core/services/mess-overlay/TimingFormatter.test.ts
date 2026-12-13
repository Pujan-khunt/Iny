/**
 * Unit tests for 12-hour timing adjustment formatting.
 */
import { describe, expect, it } from "vitest";
import { formatTimingAdjustment } from "../../../../src/core/services/mess-overlay/TimingFormatter";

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
			input: { opensAt: null, closesAt: "21:45", reason: null },
			expected: "Open until 9:45 PM",
		},
		{
			input: { opensAt: "00:30", closesAt: null, reason: null },
			expected: "Opens at 12:30 AM",
		},
		{
			input: { opensAt: "08:00", closesAt: null, reason: "Late setup" },
			expected: "Opens at 8:00 AM (Late setup)",
		},
		{
			input: { opensAt: "09:00", closesAt: "11:00", reason: "   " },
			expected: "9:00 AM - 11:00 AM",
		},
		{
			input: { opensAt: null, closesAt: null, reason: "Delayed due to rain" },
			expected: "Delayed due to rain",
		},
		{
			input: { opensAt: null, closesAt: null, reason: null },
			expected: "Timing adjusted",
		},
		{
			input: { opensAt: "TBD", closesAt: null, reason: null },
			expected: "Opens at TBD",
		},
		{
			input: { opensAt: "25:00", closesAt: "12:60", reason: null },
			expected: "25:00 - 12:60",
		},
	])("formats $input -> $expected", ({ input, expected }) => {
		expect(formatTimingAdjustment(input)).toBe(expected);
	});
});
