/**
 * Pure domain normalizer and validator for Scaler graduation cohort batch tokens.
 * Maps admission cohorts (2023-2026) to graduation years (2027-2030), strips noise
 * words like "batch" or "group", and enforces canonical token formats.
 */

const VALID_BATCH_TOKEN_REGEX = /^(202[7-9]|2030)( [A-E])?$|^ALL_BATCHES$|^ALL_OTHER_BATCHES$/;

export class BatchTokenNormalizer {
	/**
	 * Normalizes informal batch tokens into standard graduation cohort tokens.
	 * Shifts admission cohorts (2023-2026) by +4 years (2027-2030) and strips
	 * informal words like "batch" or "group".
	 *
	 * @param token - Raw batch token string.
	 * @returns Standardized batch token.
	 */
	public static normalize(token: string): string {
		const trimmed = token.trim();
		if (trimmed === "ALL_BATCHES" || trimmed === "ALL_OTHER_BATCHES") {
			return trimmed;
		}

		const cleaned = trimmed
			.replace(/\b(?:batch|group)\b/gi, "")
			.replace(/\s+/g, " ")
			.trim();

		if (cleaned === "ALL_BATCHES" || cleaned === "ALL_OTHER_BATCHES") {
			return cleaned;
		}

		const shifted = cleaned
			.replace(/^2023(?=\b| )/, "2027")
			.replace(/^2024(?=\b| )/, "2028")
			.replace(/^2025(?=\b| )/, "2029")
			.replace(/^2026(?=\b| )/, "2030");

		return shifted.replace(
			/^(202[7-9]|2030) ([a-e])$/i,
			(_, year, sec) => `${year} ${sec.toUpperCase()}`,
		);
	}
}

export const normalizeBatchToken = BatchTokenNormalizer.normalize;

/**
 * Normalizes and validates an unknown value as a canonical graduation batch token.
 *
 * @param value - Candidate batch token input.
 * @returns Normalized canonical batch token.
 * @throws Error When the input is not a string or fails canonical format validation.
 */
export function parseBatchToken(value: unknown): string {
	if (typeof value !== "string") {
		throw new Error("Invalid batch token: expected string");
	}
	const normalized = BatchTokenNormalizer.normalize(value);
	if (!VALID_BATCH_TOKEN_REGEX.test(normalized)) {
		throw new Error(`Invalid batch token: "${value}"`);
	}
	return normalized;
}
