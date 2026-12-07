/**
 * Pure temporal utilities for Indian Standard Time (IST, UTC+05:30)
 * and timezone-free ISO calendar dates (YYYY-MM-DD).
 * Zero external runtime dependencies and zero implicit system-clock reads.
 */

// India observes a fixed UTC+05:30 offset year-round with no Daylight Saving Time.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WEEKDAYS: readonly string[] = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];
const MONTHS: readonly string[] = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];
const ORDINAL_SUFFIXES: Readonly<Record<number, string>> = {
	1: "st",
	2: "nd",
	3: "rd",
};

interface ISTDateParts {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hours: number;
	readonly minutes: number;
}

function assertValidDate(date: Date): void {
	if (Number.isNaN(date.getTime())) {
		throw new RangeError("Expected a valid Date.");
	}
}

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

function formatISOCalendarDate(year: number, month: number, day: number): string {
	// Only year needs bounds checks: Date guarantees month and day are 1–2 digit positive ints, while year spans -271821..+275760 (or NaN on overflow).
	if (Number.isNaN(year) || year < 0 || year > 9999) {
		throw new RangeError("Date exceeds ISO calendar bounds.");
	}
	return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}

function getISTDateParts(date: Date): ISTDateParts {
	assertValidDate(date);
	// Shift by +05:30 and read UTC getters so results never depend on the host OS timezone.
	const istDate = new Date(date.getTime() + IST_OFFSET_MS);
	return {
		year: istDate.getUTCFullYear(),
		month: istDate.getUTCMonth() + 1,
		day: istDate.getUTCDate(),
		hours: istDate.getUTCHours(),
		minutes: istDate.getUTCMinutes(),
	};
}

/** Returns the 'YYYY-MM-DD' calendar date in IST for `date`. */
export function getISTISODate(date: Date): string {
	const { year, month, day } = getISTDateParts(date);
	return formatISOCalendarDate(year, month, day);
}

/** Returns elapsed minutes since 00:00 IST for `date` (0–1439). */
export function getISTMinutesSinceMidnight(date: Date): number {
	const { hours, minutes } = getISTDateParts(date);
	return hours * 60 + minutes;
}

/** Formats `date` as a locale-independent 'YYYY-MM-DD HH:mm IST' timestamp. */
export function formatISTCompactTimestamp(date: Date): string {
	const { year, month, day, hours, minutes } = getISTDateParts(date);
	return `${formatISOCalendarDate(year, month, day)} ${pad2(hours)}:${pad2(minutes)} IST`;
}

/**
 * Formats `date` into full conversational English in IST
 * (e.g. 'Monday, 12 October 2026 at 2:30:00 pm').
 */
export function formatISTLocaleTimestamp(date: Date): string {
	assertValidDate(date);
	// Delegates to ICU locale formatting because callers only need readable prose for LLM
	// prompt context, where minor punctuation differences across Node/ICU builds don't matter.
	return date.toLocaleString("en-IN", {
		timeZone: "Asia/Kolkata",
		dateStyle: "full",
		timeStyle: "medium",
	});
}

function parseStrictISODate(value: string): Date | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
		return null;
	}
	const [year, month, day] = value.split("-").map(Number);
	// Parse as ISO UTC midnight (not Date.UTC, which maps years 0–99 to 1900–1999)
	// and verify components didn't silently roll over (e.g. 2026-02-29 -> 2026-03-01).
	const date = new Date(`${value}T00:00:00.000Z`);
	if (
		date.getUTCFullYear() !== year ||
		date.getUTCMonth() + 1 !== month ||
		date.getUTCDate() !== day
	) {
		return null;
	}
	return date;
}

function requireISODate(isoDate: string): Date {
	const date = parseStrictISODate(isoDate);
	if (date === null) {
		throw new RangeError("Expected a valid ISO date.");
	}
	return date;
}

/** Returns true only for a real calendar date formatted strictly as YYYY-MM-DD. */
export function isValidISODate(value: string): boolean {
	return parseStrictISODate(value) !== null;
}

/** Shifts a strict YYYY-MM-DD calendar date by `days` integer calendar days. */
export function shiftISODate(isoDate: string, days: number): string {
	const date = requireISODate(isoDate);
	if (!Number.isInteger(days)) {
		throw new RangeError("Expected an integer day offset.");
	}
	date.setUTCDate(date.getUTCDate() + days);
	return formatISOCalendarDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/** Returns integer calendar days from `from` to `to` (negative if `to` precedes `from`). */
export function daysBetweenISODates(from: string, to: string): number {
	const fromDate = requireISODate(from);
	const toDate = requireISODate(to);
	return (toDate.getTime() - fromDate.getTime()) / MS_PER_DAY;
}

function formatOrdinal(day: number): string {
	// English breaks the 1st/2nd/3rd pattern for 11th, 12th, and 13th.
	if (day >= 11 && day <= 13) {
		return `${day}th`;
	}
	return `${day}${ORDINAL_SUFFIXES[day % 10] ?? "th"}`;
}

/**
 * Formats a strict YYYY-MM-DD date as natural text (e.g. 'Today, Sunday, 8th Nov').
 * Prepends 'Today, ', 'Tomorrow, ', or 'Yesterday, ' relative to IST when `now` is given.
 */
export function formatNaturalDate(isoDate: string, now?: Date | null): string {
	const date = requireISODate(isoDate);
	const weekday = WEEKDAYS[date.getUTCDay()];
	const month = MONTHS[date.getUTCMonth()];
	const dayOrdinal = formatOrdinal(date.getUTCDate());

	let prefix = "";
	if (now !== undefined && now !== null) {
		const dayDelta = daysBetweenISODates(getISTISODate(now), isoDate);
		if (dayDelta === 0) {
			prefix = "Today, ";
		} else if (dayDelta === 1) {
			prefix = "Tomorrow, ";
		} else if (dayDelta === -1) {
			prefix = "Yesterday, ";
		}
	}

	return `${prefix}${weekday}, ${dayOrdinal} ${month}`;
}
