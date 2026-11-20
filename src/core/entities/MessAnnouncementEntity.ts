import { z } from "zod";
import type { MealSlot, MessVendor } from "./MessMealEntity";

export function normalizeBatchToken(token: string): string {
	const cleaned = token.trim().replace(/\b(?:batch|group)\s+/gi, "");
	if (cleaned === "ALL_BATCHES" || cleaned === "ALL_OTHER_BATCHES") return cleaned;
	return cleaned
		.replace(/^2023(\b| )/, "2027$1")
		.replace(/^2024(\b| )/, "2028$1")
		.replace(/^2025(\b| )/, "2029$1")
		.replace(/^2026(\b| )/, "2030$1");
}

const batchTokenSchema = z.preprocess(
	(val) => (typeof val === "string" ? normalizeBatchToken(val) : val),
	z
		.string()
		.trim()
		.regex(/^(202[7-9]|2030)( [A-E])?$|^ALL_BATCHES$|^ALL_OTHER_BATCHES$/, "Invalid batch token"),
);

export const LocationSplitPayloadSchema = z
	.object({
		hostelBatches: z.array(batchTokenSchema),
		collegeBatches: z.array(batchTokenSchema),
		note: z.string().trim().min(1).nullable().optional().default(null),
	})
	.refine((d) => d.hostelBatches.length > 0 || d.collegeBatches.length > 0, {
		message: "At least one venue must contain batch assignments",
	})
	.refine(
		(d) => !(d.hostelBatches.includes("ALL_BATCHES") && d.collegeBatches.includes("ALL_BATCHES")),
		{
			message: "Cannot allocate ALL_BATCHES to both hostel and college simultaneously",
		},
	);

export type LocationSplitPayload = z.infer<typeof LocationSplitPayloadSchema>;

const timeFormat = z
	.string()
	.regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Invalid 24h time format (HH:mm)")
	.nullable()
	.optional()
	.default(null);

export const TimingAdjustmentPayloadSchema = z
	.object({
		opensAt: timeFormat,
		closesAt: timeFormat,
		reason: z.string().trim().min(1).nullable().optional().default(null),
	})
	.refine((d) => d.opensAt != null || d.closesAt != null, {
		message: "At least one of opensAt or closesAt must be specified for timing adjustments",
	})
	.refine((d) => !d.opensAt || !d.closesAt || d.closesAt > d.opensAt, {
		message: "closesAt must be chronologically after opensAt",
	});

export type TimingAdjustmentPayload = z.infer<typeof TimingAdjustmentPayloadSchema>;

export const DishUpdatePayloadSchema = z.discriminatedUnion("changeType", [
	z
		.object({
			changeType: z.literal("replacement"),
			originalItem: z.string().trim().min(1, "Original item must be non-empty"),
			newItem: z.string().trim().min(1, "New item must be non-empty"),
		})
		.refine((d) => d.originalItem.toLowerCase() !== d.newItem.toLowerCase(), {
			message: "New item cannot be identical to original item",
		}),
	z.object({ changeType: z.literal("addition"), addedItem: z.string().trim().min(1) }),
	z.object({ changeType: z.literal("cancellation"), cancelledItem: z.string().trim().min(1) }),
	z.object({
		changeType: z.literal("full_replacement"),
		items: z.array(z.string().trim().min(1)).min(1, "Full replacement must have at least one dish"),
	}),
]);

export type DishUpdatePayload = z.infer<typeof DishUpdatePayloadSchema>;

export const MealSwapPayloadSchema = z.object({
	peerDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "peerDate must be YYYY-MM-DD"),
	peerSlot: z.enum(["breakfast", "lunch", "dinner"]),
	reason: z.string().trim().min(1).nullable().optional().default(null),
});

export type MealSwapPayload = z.infer<typeof MealSwapPayloadSchema>;
export type MessAnnouncementType =
	"location_split" | "timing_adjustment" | "dish_update" | "meal_swap";
export type AnnouncementDetails =
	LocationSplitPayload | TimingAdjustmentPayload | DishUpdatePayload | MealSwapPayload;

export interface MessAnnouncementEntityProps {
	id?: number | null;
	announcementType: MessAnnouncementType;
	mealDate: string;
	mealSlot: MealSlot | null;
	vendor: MessVendor | null;
	details: AnnouncementDetails;
	sourceMessageId: string;
	isActive?: boolean;
	ingestedAt?: Date;
	deletedAt?: Date | null;
}

export class MessAnnouncementEntity {
	public readonly id: number | null;
	public readonly announcementType: MessAnnouncementType;
	public readonly mealDate: string;
	public readonly mealSlot: MealSlot | null;
	public readonly vendor: MessVendor | null;
	public readonly details: AnnouncementDetails;
	public readonly sourceMessageId: string;
	public readonly isActive: boolean;
	public readonly ingestedAt: Date;
	public readonly deletedAt: Date | null;

	constructor(p: MessAnnouncementEntityProps) {
		this.id = p.id ?? null;
		this.announcementType = p.announcementType;
		this.mealDate = p.mealDate;
		this.mealSlot = p.mealSlot;
		this.vendor = p.vendor;
		this.details = p.details;
		this.sourceMessageId = p.sourceMessageId;
		this.isActive = p.isActive ?? true;
		this.ingestedAt = p.ingestedAt ?? new Date();
		this.deletedAt = p.deletedAt ?? null;
	}
}
