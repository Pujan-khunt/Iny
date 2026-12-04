/**
 * Pure domain normalizer and validator for Scaler graduation cohort batch tokens.
 * Maps admission cohorts (2023-2026) to graduation years (2027-2030), strips noise
 * words like "batch" or "group", expands compound shorthands (e.g. "2029 A,C"),
 * and enforces the closed set of valid cohort tokens.
 */

export const VALID_BATCH_TOKENS: ReadonlySet<string> = new Set([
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
	"ALL_BATCHES",
	"ALL_OTHER_BATCHES",
]);

const ADMISSION_TO_GRADUATION_YEAR: Readonly<Record<string, string>> = {
	"2023": "2027",
	"2024": "2028",
	"2025": "2029",
	"2026": "2030",
};

function shiftCohortYear(year: string): string {
	return ADMISSION_TO_GRADUATION_YEAR[year] ?? year;
}

function cleanBatchInput(token: string): string {
	const trimmed = token.trim();
	if (trimmed === "ALL_BATCHES" || trimmed === "ALL_OTHER_BATCHES") {
		return trimmed;
	}
	return trimmed
		.replace(/\b(?:batches|batch|groups|group|sections|section)\b/gi, "")
		.replace(/\s+/g, " ")
		.trim();
}

function splitSectionList(sectionsRaw: string): string[] {
	return sectionsRaw
		.replace(/\band\b/gi, ",")
		.split(/[\s,&]+/)
		.map((sec) => sec.trim().toUpperCase())
		.filter(Boolean);
}

function deduplicatePreservingOrder(tokens: readonly string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const token of tokens) {
		if (!seen.has(token)) {
			seen.add(token);
			result.push(token);
		}
	}
	return result;
}

export class BatchTokenNormalizer {
	/**
	 * Normalizes a single informal batch token into a standard graduation cohort token.
	 * Shifts admission cohorts (2023-2026) by +4 years (2027-2030) and strips
	 * informal words like "batch" or "group".
	 *
	 * @param token - Raw batch token string.
	 * @returns Standardized batch token.
	 */
	public static normalize(token: string): string {
		const cleaned = cleanBatchInput(token);
		if (cleaned === "ALL_BATCHES" || cleaned === "ALL_OTHER_BATCHES") {
			return cleaned;
		}

		const singleOfYear = /^([a-z])\s+of\s+(20\d{2})$/i.exec(cleaned);
		if (singleOfYear) {
			return `${shiftCohortYear(singleOfYear[2])} ${singleOfYear[1].toUpperCase()}`;
		}

		const yearWithSection = /^(20\d{2})\s*([a-z])$/i.exec(cleaned);
		if (yearWithSection) {
			return `${shiftCohortYear(yearWithSection[1])} ${yearWithSection[2].toUpperCase()}`;
		}

		const yearOnly = /^(20\d{2})$/.exec(cleaned);
		if (yearOnly) {
			return shiftCohortYear(yearOnly[1]);
		}

		return cleaned;
	}
}

export const normalizeBatchToken = BatchTokenNormalizer.normalize;

/**
 * Expands compound cohort/section shorthands (e.g. `"2029 A,C"`, `"2029 A B"`,
 * `"Batch A & B of 2028"`, `"2028, 2027"`) into normalized atomic batch tokens.
 */
export function expandBatchToken(raw: string): string[] {
	const cleaned = cleanBatchInput(raw);
	if (!cleaned || cleaned === "ALL_BATCHES" || cleaned === "ALL_OTHER_BATCHES") {
		return [cleaned];
	}

	const sectionsOfYear =
		/^([a-z](?:(?:\s*,\s*|\s*&\s*|\s+and\s+|\s+)[a-z])*)\s+of\s+(20\d{2})$/i.exec(cleaned);
	if (sectionsOfYear) {
		const year = shiftCohortYear(sectionsOfYear[2]);
		return splitSectionList(sectionsOfYear[1]).map((sec) => `${year} ${sec}`);
	}

	const yearMultiSections =
		/^(20\d{2})\s+([a-z](?:(?:\s*,\s*|\s*&\s*|\s+and\s+|\s+)[a-z])+)$/i.exec(cleaned);
	if (yearMultiSections) {
		const year = shiftCohortYear(yearMultiSections[1]);
		return splitSectionList(yearMultiSections[2]).map((sec) => `${year} ${sec}`);
	}

	const multiYears = /^(20\d{2}(?:(?:\s*,\s*|\s*&\s*|\s+and\s+|\s+)(?:20\d{2}))+)$/i.exec(cleaned);
	if (multiYears) {
		return cleaned
			.replace(/\band\b/gi, ",")
			.split(/[\s,&]+/)
			.filter(Boolean)
			.map(shiftCohortYear);
	}

	return [BatchTokenNormalizer.normalize(cleaned)];
}

/**
 * Expands and deduplicates an array of raw/compound batch tokens while preserving order.
 */
export function expandBatchTokens(tokens: readonly string[]): string[] {
	return deduplicatePreservingOrder(tokens.flatMap(expandBatchToken));
}

/**
 * Normalizes and validates an unknown value as a canonical graduation batch token.
 *
 * @param value - Candidate batch token input.
 * @returns Normalized canonical batch token.
 * @throws Error When the input is not a string or is absent from `VALID_BATCH_TOKENS`.
 */
export function parseBatchToken(value: unknown): string {
	if (typeof value !== "string") {
		throw new Error("Invalid batch token: expected string");
	}
	const normalized = BatchTokenNormalizer.normalize(value);
	if (!VALID_BATCH_TOKENS.has(normalized)) {
		throw new Error(`Invalid batch token: "${value}"`);
	}
	return normalized;
}

/**
 * Expands, normalizes, validates, and deduplicates an array of batch token entries.
 *
 * @param values - Candidate batch token elements (single or compound strings).
 * @returns Deduplicated array of canonical batch tokens.
 * @throws Error When any entry is non-string or expands to an unknown batch token.
 */
export function parseBatchTokens(values: readonly unknown[]): string[] {
	const parsed: string[] = [];
	for (const value of values) {
		if (typeof value !== "string") {
			throw new Error("Invalid batch token: expected string");
		}
		for (const expanded of expandBatchToken(value)) {
			parsed.push(parseBatchToken(expanded));
		}
	}
	return deduplicatePreservingOrder(parsed);
}
