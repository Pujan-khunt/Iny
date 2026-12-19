/**
 * Canonical intermediate extraction schemas, discriminated `ExtractedPayload` union,
 * and pure domain normalizations shared across Passes 1, 3, and 4.
 */
import { z } from "zod";
import { mealSlotSchema, vendorSchema } from "../../entities/MessMeal";
import type { JsonLLMResponse } from "../../ports/JsonLLMPort";
import { expandBatchTokens } from "../../utils/BatchTokens";
import { getISTISODate } from "../../utils/Temporal";
import { parseLlmJson } from "./LlmPassHelpers";

const ALWAYS_NON_VEG_WORDS: ReadonlySet<string> = new Set([
	"egg",
	"eggs",
	"chicken",
	"fish",
	"mutton",
	"prawn",
	"prawns",
]);
const QUALIFIABLE_NON_VEG_WORDS: ReadonlySet<string> = new Set([
	"keema",
	"kheema",
	"meat",
	"omelet",
	"omelette",
]);
const VEG_QUALIFIER_WORDS: ReadonlySet<string> = new Set([
	"veg",
	"vegetarian",
	"soya",
	"soy",
	"paneer",
	"nutri",
	"mock",
	"mushroom",
]);

/** Returns true when any slash-separated dish segment names a non-vegetarian item. */
export function isNonVegDish(dish: string): boolean {
	for (const segment of dish.toLowerCase().split("/")) {
		const words = segment.match(/[a-z]+/g);
		if (!words) {
			continue;
		}
		let seenVegQualifier = false;
		for (const word of words) {
			if (ALWAYS_NON_VEG_WORDS.has(word)) {
				return true;
			}
			if (VEG_QUALIFIER_WORDS.has(word)) {
				seenVegQualifier = true;
				continue;
			}
			if (QUALIFIABLE_NON_VEG_WORDS.has(word) && !seenVegQualifier) {
				return true;
			}
		}
	}
	return false;
}

export { normalizeDishName } from "../../utils/DishSpelling";

const menuSlotDraftSchema = z
	.object({
		mealDate: z.string(),
		mealSlot: mealSlotSchema,
		items: z.array(z.string()).readonly(),
	})
	.readonly();

export const menuExtractionSchema = z
	.object({
		vendor: vendorSchema,
		slots: z.array(menuSlotDraftSchema).readonly(),
	})
	.readonly();

const nullableStringSchema = z
	.string()
	.nullable()
	.optional()
	.transform((v) => v ?? null);

const announcementDraftSchema = z.discriminatedUnion("announcementType", [
	z
		.object({
			announcementType: z.literal("location_split"),
			mealDate: z.string(),
			mealSlot: mealSlotSchema.nullable(),
			vendor: vendorSchema.nullable(),
			details: z
				.object({
					hostelBatches: z.array(z.string()).readonly(),
					collegeBatches: z.array(z.string()).readonly(),
					note: nullableStringSchema,
				})
				.readonly(),
		})
		.readonly(),
	z
		.object({
			announcementType: z.literal("timing_adjustment"),
			mealDate: z.string(),
			mealSlot: mealSlotSchema.nullable(),
			vendor: vendorSchema.nullable(),
			details: z
				.object({
					opensAt: nullableStringSchema,
					closesAt: nullableStringSchema,
					reason: nullableStringSchema,
				})
				.readonly(),
		})
		.readonly(),
	z
		.object({
			announcementType: z.literal("dish_update"),
			mealDate: z.string(),
			mealSlot: mealSlotSchema.nullable(),
			vendor: vendorSchema.nullable(),
			details: z.discriminatedUnion("changeType", [
				z
					.object({
						changeType: z.literal("replacement"),
						originalItem: z.string(),
						newItem: z.string(),
					})
					.readonly(),
				z
					.object({
						changeType: z.literal("addition"),
						addedItem: z.string(),
					})
					.readonly(),
				z
					.object({
						changeType: z.literal("cancellation"),
						cancelledItem: z.string(),
					})
					.readonly(),
				z
					.object({
						changeType: z.literal("full_replacement"),
						items: z.array(z.string()).readonly(),
						reason: nullableStringSchema,
					})
					.readonly(),
			]),
		})
		.readonly(),
	z
		.object({
			announcementType: z.literal("meal_swap"),
			mealDate: z.string(),
			mealSlot: mealSlotSchema.nullable(),
			vendor: vendorSchema.nullable(),
			details: z
				.object({
					swappedWithDate: z.string(),
					swappedWithSlot: mealSlotSchema,
					reason: nullableStringSchema,
				})
				.readonly(),
		})
		.readonly(),
]);

export const announcementExtractionSchema = z
	.object({
		announcements: z.array(announcementDraftSchema).readonly(),
	})
	.readonly();

export type MenuSlotDraft = z.infer<typeof menuSlotDraftSchema>;
export type MenuExtractionOutput = z.infer<typeof menuExtractionSchema>;
export type MessAnnouncementDraft = z.infer<typeof announcementDraftSchema>;

export type ExtractionKind = "menu" | "announcement";

export type ExtractedPayload =
	| { readonly kind: "menu"; readonly data: MenuExtractionOutput }
	| { readonly kind: "announcement"; readonly data: readonly MessAnnouncementDraft[] };

function getISTYear(sentAt: Date): number {
	return Number(getISTISODate(sentAt).slice(0, 4));
}

/** Repairs common `2029` year typos against `sentYear` without altering day-of-month `29`. */
export function normalizeDateTypo(dateStr: string, sentYear: number): string {
	if (!dateStr) return dateStr;
	return dateStr
		.replace(/^2029([-/])/, `${sentYear}$1`)
		.replace(/^(\d{1,2}[/-]\d{1,2}[/-])29$/, `$1${sentYear}`);
}

/** Normalizes menu date typos and promotes `cheftalk_jain` to `cheftalk_regular` when non-veg items appear. */
export function normalizeMenuExtraction(
	data: MenuExtractionOutput,
	sentAt: Date,
): MenuExtractionOutput {
	const sentYear = getISTYear(sentAt);
	const slots = data.slots.map((slot) => ({
		...slot,
		mealDate: normalizeDateTypo(slot.mealDate, sentYear),
	}));
	const hasNonVeg = slots.some((slot) => slot.items.some((item) => isNonVegDish(item)));
	const vendor = hasNonVeg && data.vendor === "cheftalk_jain" ? "cheftalk_regular" : data.vendor;
	return { vendor, slots };
}

/** Normalizes announcement date typos and expands compound batch shorthands without throwing. */
export function normalizeAnnouncementExtraction(
	items: readonly MessAnnouncementDraft[],
	sentAt: Date,
): readonly MessAnnouncementDraft[] {
	const sentYear = getISTYear(sentAt);
	return items.map((ann) => {
		const mealDate = normalizeDateTypo(ann.mealDate, sentYear);
		if (ann.announcementType === "meal_swap") {
			return {
				...ann,
				mealDate,
				details: {
					...ann.details,
					swappedWithDate: normalizeDateTypo(ann.details.swappedWithDate, sentYear),
				},
			};
		}
		if (ann.announcementType === "location_split") {
			return {
				...ann,
				mealDate,
				details: {
					...ann.details,
					hostelBatches: expandBatchTokens(ann.details.hostelBatches),
					collegeBatches: expandBatchTokens(ann.details.collegeBatches),
				},
			};
		}
		return { ...ann, mealDate };
	});
}

/**
 * Serializes an `ExtractedPayload` back to the LLM prompt wire shape, wrapping
 * announcements under `{ announcements }` to match `extract_announcement.v3` and `repair.v3`.
 */
export function toWireExtraction(payload: ExtractedPayload): unknown {
	return payload.kind === "menu" ? payload.data : { announcements: payload.data };
}

/** Parses and normalizes an LLM extraction/repair response for either `"menu"` or `"announcement"`. */
export function parseAndNormalizeExtraction(
	result: JsonLLMResponse,
	kind: ExtractionKind,
	sentAt: Date,
	contextLabel: string,
): ExtractedPayload {
	if (kind === "menu") {
		const parsed = parseLlmJson(result, menuExtractionSchema, contextLabel);
		return { kind: "menu", data: normalizeMenuExtraction(parsed, sentAt) };
	}
	const parsed = parseLlmJson(result, announcementExtractionSchema, contextLabel);
	return {
		kind: "announcement",
		data: normalizeAnnouncementExtraction(parsed.announcements, sentAt),
	};
}
