/**
 * Pure domain schemas, types, and parsers for structured mess announcement JSONB payloads
 * (`location_split`, `timing_adjustment`, `dish_update`, `meal_swap`).
 */

import { z } from "zod";
import { parseBatchTokens } from "../utils/BatchTokens";
import { isValidISODate } from "../utils/Temporal";
import { mealSlotSchema, type MealSlot, type Vendor } from "./MessMeal";

const TIME_24H_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const nonEmptyStringSchema = z.string().trim().min(1);
const optionalNonEmptyStringSchema = nonEmptyStringSchema.nullish().transform((v) => v ?? null);
const optionalTime24hSchema = z
	.string()
	.regex(TIME_24H_REGEX, "Invalid time format (expected HH:mm)")
	.nullish()
	.transform((v) => v ?? null);
const batchTokenListSchema = z
	.array(z.string())
	.transform((tokens): readonly string[] => parseBatchTokens(tokens));

const locationSplitPayloadSchema = z
	.object({
		hostelBatches: batchTokenListSchema,
		collegeBatches: batchTokenListSchema,
		note: optionalNonEmptyStringSchema,
	})
	.refine((d) => d.hostelBatches.length > 0 || d.collegeBatches.length > 0, {
		message: "At least one venue must contain batch assignments",
	})
	.refine(
		(d) => !(d.hostelBatches.includes("ALL_BATCHES") && d.collegeBatches.includes("ALL_BATCHES")),
		{
			message: "Cannot allocate ALL_BATCHES to both hostel and college simultaneously",
		},
	)
	.readonly();

const timingAdjustmentPayloadSchema = z
	.object({
		opensAt: optionalTime24hSchema,
		closesAt: optionalTime24hSchema,
		reason: optionalNonEmptyStringSchema,
	})
	.refine((d) => d.opensAt !== null || d.closesAt !== null, {
		message: "At least one of opensAt or closesAt must be specified for timing adjustments",
	})
	.refine((d) => d.opensAt === null || d.closesAt === null || d.closesAt > d.opensAt, {
		message: "closesAt must be chronologically after opensAt",
	})
	.readonly();

const dishUpdatePayloadSchema = z.discriminatedUnion("changeType", [
	z
		.object({
			changeType: z.literal("replacement"),
			originalItem: nonEmptyStringSchema,
			newItem: nonEmptyStringSchema,
		})
		.refine((d) => d.originalItem.toLowerCase() !== d.newItem.toLowerCase(), {
			message: "New item cannot be identical to original item",
		})
		.readonly(),
	z
		.object({
			changeType: z.literal("addition"),
			addedItem: nonEmptyStringSchema,
		})
		.readonly(),
	z
		.object({
			changeType: z.literal("cancellation"),
			cancelledItem: nonEmptyStringSchema,
		})
		.readonly(),
	z
		.object({
			changeType: z.literal("full_replacement"),
			items: z
				.array(nonEmptyStringSchema)
				.min(1, "Full replacement must have at least one dish")
				.readonly(),
		})
		.readonly(),
]);

const mealSwapPayloadSchema = z
	.object({
		swappedWithDate: z.string().refine(isValidISODate, {
			message: "swappedWithDate must be a valid YYYY-MM-DD date",
		}),
		swappedWithSlot: mealSlotSchema,
		reason: optionalNonEmptyStringSchema,
	})
	.readonly();

export type LocationSplitPayload = z.infer<typeof locationSplitPayloadSchema>;
export type TimingAdjustmentPayload = z.infer<typeof timingAdjustmentPayloadSchema>;
export type DishUpdatePayload = z.infer<typeof dishUpdatePayloadSchema>;
export type MealSwapPayload = z.infer<typeof mealSwapPayloadSchema>;

export type MessAnnouncementType =
	"location_split" | "timing_adjustment" | "dish_update" | "meal_swap";

export type MessAnnouncementPayload =
	LocationSplitPayload | TimingAdjustmentPayload | DishUpdatePayload | MealSwapPayload;

export interface MessAnnouncement {
	readonly announcementType: MessAnnouncementType;
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly vendor: Vendor | null;
	readonly details: MessAnnouncementPayload;
}

/** Validates and normalizes a `location_split` announcement payload. */
export function parseLocationSplitPayload(raw: unknown): LocationSplitPayload {
	return locationSplitPayloadSchema.parse(raw);
}

/** Validates a `timing_adjustment` announcement payload. */
export function parseTimingAdjustmentPayload(raw: unknown): TimingAdjustmentPayload {
	return timingAdjustmentPayloadSchema.parse(raw);
}

/** Validates a discriminated `dish_update` announcement payload. */
export function parseDishUpdatePayload(raw: unknown): DishUpdatePayload {
	return dishUpdatePayloadSchema.parse(raw);
}

/** Validates a `meal_swap` announcement payload. */
export function parseMealSwapPayload(raw: unknown): MealSwapPayload {
	return mealSwapPayloadSchema.parse(raw);
}
