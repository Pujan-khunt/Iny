/**
 * Pure domain utilities for expanding, normalizing, and validating Scaler cohort batch tokens.
 * Maps admission cohorts (2023–2026) to graduation years (2027–2030), expands compound
 * shorthands (e.g. "2029 A,C", "Batch A & B of 2028"), and validates against active cohorts.
 */

export const ALL_BATCHES_TOKEN = "ALL_BATCHES";
export const ALL_OTHER_BATCHES_TOKEN = "ALL_OTHER_BATCHES";

const VALID_BATCH_TOKENS: ReadonlySet<string> = new Set([
	"2027",
	"2028",
	"2029",
	"2030",
	"2028 A",
	"2028 B",
	"2029 A",
	"2029 B",
	"2029 C",
	"2030 A",
	"2030 B",
	"2030 C",
	"2030 D",
	"2030 E",
	ALL_BATCHES_TOKEN,
	ALL_OTHER_BATCHES_TOKEN,
]);

const ADMISSION_TO_GRADUATION_YEAR: Readonly<Record<string, string>> = {
	"2023": "2027",
	"2024": "2028",
	"2025": "2029",
	"2026": "2030",
};

const YEAR_PATTERN = /^20\d{2}$/;
const SECTION_PATTERN = /^[a-z]$/i;

function toGraduationYear(year: string): string {
	return ADMISSION_TO_GRADUATION_YEAR[year] ?? year;
}

function expandSingleToken(raw: string): string[] {
	const trimmed = raw.trim();
	if (trimmed === "" || trimmed === ALL_BATCHES_TOKEN || trimmed === ALL_OTHER_BATCHES_TOKEN) {
		return [trimmed];
	}

	const parts = trimmed
		.replace(/\b(?:batch(?:es)?|groups?|sections?|and|of)\b/gi, " ")
		.replace(/\b(20\d{2})([a-z])\b/gi, "$1 $2")
		.split(/[\s,&]+/)
		.filter((part) => part.length > 0);

	if (parts.length === 0) {
		return [trimmed];
	}

	const years = parts.filter((part) => YEAR_PATTERN.test(part));
	const sections = parts.filter((part) => SECTION_PATTERN.test(part));

	if (years.length === parts.length) {
		return years.map(toGraduationYear);
	}
	if (years.length === 1 && sections.length === parts.length - 1) {
		const year = toGraduationYear(years[0]);
		return sections.map((section) => `${year} ${section.toUpperCase()}`);
	}
	return [trimmed];
}

/** Expands and normalizes raw or compound batch strings without throwing. */
export function expandBatchTokens(tokens: readonly string[]): string[] {
	const expanded = tokens.flatMap(expandSingleToken);
	// JS Set deduplicates while guaranteeing first-seen insertion order.
	return Array.from(new Set(expanded));
}

/** Expands, normalizes, and strictly validates raw batch entries against active cohorts. */
export function parseBatchTokens(values: readonly unknown[]): string[] {
	const strings: string[] = [];
	for (const value of values) {
		if (typeof value !== "string") {
			throw new Error("Invalid batch token: expected string");
		}
		strings.push(value);
	}

	const expanded = expandBatchTokens(strings);
	for (const token of expanded) {
		if (!VALID_BATCH_TOKENS.has(token)) {
			throw new Error(`Invalid batch token: "${token}"`);
		}
	}
	return expanded;
}
