import { z } from "zod";

/**
 * Normalizes batch tokens and provides schema validation for graduation cohorts.
 */
export class BatchTokenNormalizer {
	/**
	 * Normalizes informal batch tokens into standard graduation cohort tokens.
	 * Shifts admission cohorts (2023-2026) by +4 years (2027-2030) and strips
	 * informal words like 'batch' or 'group'.
	 *
	 * @param token - Raw batch token string
	 * @returns Standardized batch token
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

/**
 * Zod schema validating standardized batch tokens after normalization preprocessing.
 */
export const batchTokenSchema = z.preprocess(
	(val) => (typeof val === "string" ? BatchTokenNormalizer.normalize(val) : val),
	z
		.string()
		.trim()
		.regex(/^(202[7-9]|2030)( [A-E])?$|^ALL_BATCHES$|^ALL_OTHER_BATCHES$/, "Invalid batch token"),
);

export const normalizeBatchToken = BatchTokenNormalizer.normalize;
