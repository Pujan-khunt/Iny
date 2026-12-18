/**
 * Pipeline Pass 4: pure deterministic admission gate enforcing temporal bounds, non-empty
 * slots/dishes, Title Case dish normalization, non-veg vendor safety, strict announcement
 * payload schemas, and reciprocal meal-swap synthesis without mutating inputs.
 */
import {
	parseDishUpdatePayload,
	parseLocationSplitPayload,
	parseMealSwapPayload,
	parseTimingAdjustmentPayload,
	type MealSwapAnnouncement,
	type MessAnnouncement,
} from "../../entities/MessAnnouncement";
import type { MessMeal } from "../../entities/MessMeal";
import { daysBetweenISODates, getISTISODate, isValidISODate } from "../../utils/Temporal";
import {
	NON_VEG_REGEX,
	normalizeDishName,
	type ExtractedPayload,
	type MenuExtractionOutput,
	type MenuSlotDraft,
	type MessAnnouncementDraft,
} from "./MessExtraction";

const MIN_DAY_OFFSET = -7;
const MAX_DAY_OFFSET = 14;

export type ValidatedPayload =
	| { readonly kind: "menu"; readonly meals: readonly MessMeal[] }
	| { readonly kind: "announcement"; readonly announcements: readonly MessAnnouncement[] };

function validateTemporalBounds(dateStr: string, sentISTDate: string): void {
	if (!isValidISODate(dateStr)) {
		throw new Error(`Invalid ISO date format: ${dateStr}`);
	}
	const diff = daysBetweenISODates(sentISTDate, dateStr);
	if (diff < MIN_DAY_OFFSET || diff > MAX_DAY_OFFSET) {
		throw new Error(
			`Date ${dateStr} is outside [${MIN_DAY_OFFSET}, +${MAX_DAY_OFFSET}] days of sentAt`,
		);
	}
}

function validateAndNormalizeSlot(
	slot: MenuSlotDraft,
	sentISTDate: string,
): {
	readonly mealDate: string;
	readonly mealSlot: MessMeal["mealSlot"];
	readonly items: readonly string[];
	readonly hasNonVeg: boolean;
} {
	if (slot.items.length === 0) {
		throw new Error("Meal slot must contain at least one dish item");
	}
	let hasNonVeg = false;
	const items: string[] = [];
	for (const item of slot.items) {
		if (item.trim().length === 0) {
			throw new Error("Dish items must be non-empty strings");
		}
		const normalized = normalizeDishName(item);
		if (NON_VEG_REGEX.test(normalized)) {
			hasNonVeg = true;
		}
		items.push(normalized);
	}
	validateTemporalBounds(slot.mealDate, sentISTDate);
	return { mealDate: slot.mealDate, mealSlot: slot.mealSlot, items, hasNonVeg };
}

function validateMenu(sentISTDate: string, menu: MenuExtractionOutput): readonly MessMeal[] {
	if (menu.slots.length === 0) {
		throw new Error("Extracted menu must contain at least one meal slot");
	}
	let hasNonVeg = false;
	const normalizedSlots = menu.slots.map((slot) => {
		const validated = validateAndNormalizeSlot(slot, sentISTDate);
		if (validated.hasNonVeg) {
			hasNonVeg = true;
		}
		return validated;
	});
	const vendor = hasNonVeg && menu.vendor === "cheftalk_jain" ? "cheftalk_regular" : menu.vendor;
	return normalizedSlots.map((slot) => ({
		mealDate: slot.mealDate,
		mealSlot: slot.mealSlot,
		vendor,
		items: slot.items,
	}));
}

function resolveSafeVendor(
	vendor: MessMeal["vendor"] | null,
	items: readonly string[],
): MessMeal["vendor"] | null {
	if (vendor !== "cheftalk_jain") {
		return vendor;
	}
	return items.some((item) => NON_VEG_REGEX.test(item)) ? "cheftalk_regular" : vendor;
}

function normalizeDishUpdate(
	vendor: MessMeal["vendor"] | null,
	rawDetails: unknown,
): {
	readonly vendor: MessMeal["vendor"] | null;
	readonly details: ReturnType<typeof parseDishUpdatePayload>;
} {
	const details = parseDishUpdatePayload(rawDetails);
	switch (details.changeType) {
		case "full_replacement": {
			const items = details.items.map(normalizeDishName);
			return { vendor: resolveSafeVendor(vendor, items), details: { ...details, items } };
		}
		case "addition": {
			const addedItem = normalizeDishName(details.addedItem);
			return { vendor: resolveSafeVendor(vendor, [addedItem]), details: { ...details, addedItem } };
		}
		case "replacement": {
			const newItem = normalizeDishName(details.newItem);
			return { vendor: resolveSafeVendor(vendor, [newItem]), details: { ...details, newItem } };
		}
		case "cancellation":
			return { vendor, details };
	}
}

function validateAnnouncement(sentISTDate: string, ann: MessAnnouncementDraft): MessAnnouncement {
	validateTemporalBounds(ann.mealDate, sentISTDate);
	switch (ann.announcementType) {
		case "location_split":
			return {
				announcementType: "location_split",
				mealDate: ann.mealDate,
				mealSlot: ann.mealSlot,
				vendor: ann.vendor,
				details: parseLocationSplitPayload(ann.details),
			};
		case "timing_adjustment":
			return {
				announcementType: "timing_adjustment",
				mealDate: ann.mealDate,
				mealSlot: ann.mealSlot,
				vendor: ann.vendor,
				details: parseTimingAdjustmentPayload(ann.details),
			};
		case "dish_update": {
			const normalized = normalizeDishUpdate(ann.vendor, ann.details);
			return {
				announcementType: "dish_update",
				mealDate: ann.mealDate,
				mealSlot: ann.mealSlot,
				vendor: normalized.vendor,
				details: normalized.details,
			};
		}
		case "meal_swap": {
			const details = parseMealSwapPayload(ann.details);
			validateTemporalBounds(details.swappedWithDate, sentISTDate);
			return {
				announcementType: "meal_swap",
				mealDate: ann.mealDate,
				mealSlot: ann.mealSlot,
				vendor: ann.vendor,
				details,
			};
		}
	}
}

function validateAnnouncements(
	sentISTDate: string,
	drafts: readonly MessAnnouncementDraft[],
): readonly MessAnnouncement[] {
	if (drafts.length === 0) {
		throw new Error("Extracted announcements must contain at least one announcement");
	}
	const validated = drafts.map((draft) => validateAnnouncement(sentISTDate, draft));
	const swaps = validated.filter(
		(ann): ann is MealSwapAnnouncement => ann.announcementType === "meal_swap",
	);
	if (swaps.length === 1) {
		const swap = swaps[0]!;
		validated.push({
			announcementType: "meal_swap",
			mealDate: swap.details.swappedWithDate,
			mealSlot: swap.details.swappedWithSlot,
			vendor: swap.vendor,
			details: {
				swappedWithDate: swap.mealDate,
				swappedWithSlot: swap.mealSlot ?? swap.details.swappedWithSlot,
				reason: swap.details.reason,
			},
		});
	}
	return validated;
}

export class MessPipelinePass4Gate {
	validate(sentAt: Date, payload: ExtractedPayload): ValidatedPayload {
		const sentISTDate = getISTISODate(sentAt);
		if (payload.kind === "menu") {
			return { kind: "menu", meals: validateMenu(sentISTDate, payload.data) };
		}
		return {
			kind: "announcement",
			announcements: validateAnnouncements(sentISTDate, payload.data),
		};
	}
}
