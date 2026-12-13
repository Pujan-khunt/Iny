/**
 * Pure domain resolver for applying meal announcements over active base menus.
 * Handles meal swaps, dish updates, timing adjustments, and incremental location splits
 * without any external runtime dependencies.
 */
import type {
	DishUpdatePayload,
	LocationSplitPayload,
	MealSwapPayload,
	TimingAdjustmentPayload,
} from "../entities/MessAnnouncement";
import type {
	MealSlot,
	MessMeal,
	MessMealChange,
	MessMealTimingExtension,
	ResolvedMealInfo,
	Vendor,
} from "../entities/MessMeal";
import { findMatchingDishIndex, normalizeDishText } from "./mess-overlay/DishMatcher";
import { mergeLocationSplits } from "./mess-overlay/LocationSplitMerger";
import { formatTimingAdjustment } from "./mess-overlay/TimingFormatter";

interface BaseMessAnnouncementRecord {
	readonly id: number;
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly vendor: Vendor | null;
	readonly ingestedAt: Date;
}

export interface LocationSplitAnnouncementRecord extends BaseMessAnnouncementRecord {
	readonly announcementType: "location_split";
	readonly details: LocationSplitPayload;
}

export interface TimingAdjustmentAnnouncementRecord extends BaseMessAnnouncementRecord {
	readonly announcementType: "timing_adjustment";
	readonly details: TimingAdjustmentPayload;
}

export interface DishUpdateAnnouncementRecord extends BaseMessAnnouncementRecord {
	readonly announcementType: "dish_update";
	readonly details: DishUpdatePayload;
}

export interface MealSwapAnnouncementRecord extends BaseMessAnnouncementRecord {
	readonly announcementType: "meal_swap";
	readonly details: MealSwapPayload;
}

export type MessAnnouncementRecord =
	| LocationSplitAnnouncementRecord
	| TimingAdjustmentAnnouncementRecord
	| DishUpdateAnnouncementRecord
	| MealSwapAnnouncementRecord;

export interface OverlayResolutionInput {
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly vendor: Vendor | null;
	readonly baseMeals: readonly MessMeal[];
	readonly announcements: readonly MessAnnouncementRecord[];
	readonly peerMealsBySlot?: ReadonlyMap<string, readonly MessMeal[]>;
}

interface MutableMessMeal {
	readonly mealDate: string;
	readonly mealSlot: MealSlot;
	readonly vendor: Vendor;
	items: string[];
}

export function toPeerSlotKey(mealDate: string, mealSlot: MealSlot): string {
	return `${mealDate}:${mealSlot}`;
}

function capitalizeSlot(slot: MealSlot): string {
	return slot.charAt(0).toUpperCase() + slot.slice(1);
}

function collectSwapTargetVendors(
	announcement: MealSwapAnnouncementRecord,
	queryVendor: Vendor | null,
	workingMeals: readonly MutableMessMeal[],
	targetSlot: MealSlot,
	peerMeals: readonly MessMeal[],
): Vendor[] {
	if (announcement.vendor !== null) {
		return [announcement.vendor];
	}
	if (queryVendor !== null) {
		return [queryVendor];
	}
	const vendors = new Set<Vendor>();
	for (const meal of workingMeals) {
		if (meal.mealSlot === targetSlot) {
			vendors.add(meal.vendor);
		}
	}
	for (const peerMeal of peerMeals) {
		vendors.add(peerMeal.vendor);
	}
	return [...vendors];
}

function applyMealSwapAnnouncements(
	swaps: readonly MealSwapAnnouncementRecord[],
	input: OverlayResolutionInput,
	workingMeals: MutableMessMeal[],
	mealChanges: MessMealChange[],
): void {
	for (const announcement of swaps) {
		const { details } = announcement;
		const targetSlot = announcement.mealSlot ?? input.mealSlot;
		// Unslotted swaps on full-day queries have no concrete target slot to replace.
		if (!targetSlot) {
			continue;
		}

		const peerKey = toPeerSlotKey(details.swappedWithDate, details.swappedWithSlot);
		const peerMeals = input.peerMealsBySlot?.get(peerKey) ?? [];
		const targetVendors = collectSwapTargetVendors(
			announcement,
			input.vendor,
			workingMeals,
			targetSlot,
			peerMeals,
		);

		for (const targetVendor of targetVendors) {
			const peerMeal = peerMeals.find((m) => m.vendor === targetVendor);
			const existingIdx = workingMeals.findIndex(
				(m) => m.mealSlot === targetSlot && m.vendor === targetVendor,
			);

			if (peerMeal) {
				if (existingIdx !== -1) {
					workingMeals[existingIdx].items = [...peerMeal.items];
				} else {
					workingMeals.push({
						mealDate: input.mealDate,
						mealSlot: targetSlot,
						vendor: targetVendor,
						items: [...peerMeal.items],
					});
				}
			} else if (existingIdx !== -1) {
				// Drop stale pre-swap items until the peer slot menu is ingested so diners aren't shown the wrong menu.
				workingMeals.splice(existingIdx, 1);
			}
		}

		const reasonSuffix = details.reason ? ` (${details.reason})` : "";
		mealChanges.push({
			mealDate: announcement.mealDate,
			mealSlot: announcement.mealSlot,
			targetVendor: announcement.vendor,
			changeType: "meal_swap",
			affectedItem: `${capitalizeSlot(details.swappedWithSlot)} menu from ${details.swappedWithDate}${reasonSuffix}`,
			originalItem: `${capitalizeSlot(targetSlot)} menu`,
		});
	}
}

function applyTargetedDishMatch(
	candidates: readonly MutableMessMeal[],
	targetDish: string,
	applyMatch: (items: string[], matchIndex: number) => void,
): boolean {
	let matchedAny = false;
	for (const meal of candidates) {
		const idx = findMatchingDishIndex(meal.items, targetDish);
		if (idx !== -1) {
			applyMatch(meal.items, idx);
			matchedAny = true;
		}
	}
	return matchedAny;
}

function applyDishUpdateAnnouncements(
	dishUpdates: readonly DishUpdateAnnouncementRecord[],
	workingMeals: MutableMessMeal[],
	mealChanges: MessMealChange[],
): void {
	for (const announcement of dishUpdates) {
		const { details } = announcement;
		const isUnslotted = announcement.mealSlot === null;
		const candidates = workingMeals.filter(
			(m) =>
				(isUnslotted || m.mealSlot === announcement.mealSlot) &&
				(announcement.vendor === null || m.vendor === announcement.vendor),
		);

		switch (details.changeType) {
			case "full_replacement": {
				for (const meal of candidates) {
					meal.items = [...details.items];
				}
				mealChanges.push({
					mealDate: announcement.mealDate,
					mealSlot: announcement.mealSlot,
					targetVendor: announcement.vendor,
					changeType: "full_replacement",
					affectedItem: details.items.join(", "),
					originalItem: null,
				});
				break;
			}

			case "replacement": {
				const matchedAny = applyTargetedDishMatch(
					candidates,
					details.originalItem,
					(items, idx) => {
						items[idx] = details.newItem;
					},
				);
				// Unslotted updates only emit a banner when matching a loaded slot or when no base menu is loaded.
				if (!isUnslotted || matchedAny || candidates.length === 0) {
					mealChanges.push({
						mealDate: announcement.mealDate,
						mealSlot: announcement.mealSlot,
						targetVendor: announcement.vendor,
						changeType: "replacement",
						affectedItem: details.newItem,
						originalItem: details.originalItem,
					});
				}
				break;
			}

			case "cancellation": {
				const matchedAny = applyTargetedDishMatch(
					candidates,
					details.cancelledItem,
					(items, idx) => {
						items.splice(idx, 1);
					},
				);
				if (!isUnslotted || matchedAny || candidates.length === 0) {
					mealChanges.push({
						mealDate: announcement.mealDate,
						mealSlot: announcement.mealSlot,
						targetVendor: announcement.vendor,
						changeType: "cancellation",
						affectedItem: details.cancelledItem,
						originalItem: null,
					});
				}
				break;
			}

			case "addition": {
				const addedNorm = normalizeDishText(details.addedItem);
				for (const meal of candidates) {
					const alreadyPresent = meal.items.some((item) => normalizeDishText(item) === addedNorm);
					if (!alreadyPresent) {
						meal.items.push(details.addedItem);
					}
				}
				mealChanges.push({
					mealDate: announcement.mealDate,
					mealSlot: announcement.mealSlot,
					targetVendor: announcement.vendor,
					changeType: "addition",
					affectedItem: details.addedItem,
					originalItem: null,
				});
				break;
			}
		}
	}
}

/**
 * Resolves base meals and stored announcement overlays into the final ResolvedMealInfo
 * representing what is actually served for the requested date/slot/vendor scope.
 */
export function resolveMealOverlays(input: OverlayResolutionInput): ResolvedMealInfo {
	const workingMeals: MutableMessMeal[] = input.baseMeals.map((meal) => ({
		...meal,
		items: [...meal.items],
	}));

	const relevantAnnouncements = input.announcements
		.filter(
			(a) =>
				a.mealDate === input.mealDate &&
				(input.mealSlot === null || a.mealSlot === null || a.mealSlot === input.mealSlot) &&
				(input.vendor === null || a.vendor === null || a.vendor === input.vendor),
		)
		.sort((a, b) => a.ingestedAt.getTime() - b.ingestedAt.getTime() || a.id - b.id);

	const swaps: MealSwapAnnouncementRecord[] = [];
	const dishUpdates: DishUpdateAnnouncementRecord[] = [];
	const timingRows: TimingAdjustmentAnnouncementRecord[] = [];
	const locationSplits: LocationSplitAnnouncementRecord[] = [];

	for (const announcement of relevantAnnouncements) {
		switch (announcement.announcementType) {
			case "meal_swap":
				swaps.push(announcement);
				break;
			case "dish_update":
				dishUpdates.push(announcement);
				break;
			case "timing_adjustment":
				timingRows.push(announcement);
				break;
			case "location_split":
				locationSplits.push(announcement);
				break;
		}
	}

	const mealChanges: MessMealChange[] = [];

	// Phase A: Resolve meal swaps first so dish updates apply against post-swap menus
	applyMealSwapAnnouncements(swaps, input, workingMeals, mealChanges);

	// Phase B: Resolve dish updates over active working menus
	applyDishUpdateAnnouncements(dishUpdates, workingMeals, mealChanges);

	// Phase C: Project timing adjustments into formatted extensions
	const timingExtensions: MessMealTimingExtension[] = timingRows.map((row) => ({
		mealDate: row.mealDate,
		// MessMealTimingExtension requires a concrete slot; default unslotted full-day timings to lunch.
		mealSlot: row.mealSlot ?? input.mealSlot ?? "lunch",
		targetVendor: row.vendor,
		extendedTimings: formatTimingAdjustment(row.details),
	}));

	// Phase D: Chronologically merge location splits
	const locationDetail = mergeLocationSplits(locationSplits, input.mealSlot ?? "lunch");

	const meals: MessMeal[] = workingMeals.map((meal) => ({
		mealDate: meal.mealDate,
		mealSlot: meal.mealSlot,
		vendor: meal.vendor,
		items: meal.items,
	}));

	return {
		mealDate: input.mealDate,
		mealSlot: input.mealSlot,
		meals,
		locationDetail,
		timingExtensions,
		mealChanges,
	};
}
