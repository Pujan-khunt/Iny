/**
 * Pure domain schemas, types, and IST meal-schedule helpers for the mess subsystem.
 * Models resolved daily/slot menus, seating splits, timing extensions, and dish changes.
 */

import { z } from "zod";
import {
	getISTISODate,
	getISTMinutesSinceMidnight,
	isValidISODate,
	shiftISODate,
} from "../utils/Temporal";

export const MEAL_SLOTS = ["breakfast", "lunch", "dinner"] as const;
export const VENDORS = ["cheftalk_regular", "cheftalk_jain", "tcb"] as const;

export const mealSlotSchema = z.enum(MEAL_SLOTS);
export const vendorSchema = z.enum(VENDORS);

export type MealSlot = z.infer<typeof mealSlotSchema>;
export type Vendor = z.infer<typeof vendorSchema>;
export type MealChangeType =
	"replacement" | "addition" | "cancellation" | "full_replacement" | "meal_swap";

const MEAL_CUTOFF_MINUTES_IST: Readonly<Record<MealSlot, number>> = {
	breakfast: 9 * 60 + 30, // 09:30 IST
	lunch: 14 * 60 + 30, // 14:30 IST
	dinner: 21 * 60 + 30, // 21:30 IST
};

/** Planned menu items for a single vendor, date, and meal slot. */
export interface MessMeal {
	readonly mealDate: string; // 'YYYY-MM-DD'
	readonly mealSlot: MealSlot;
	readonly vendor: Vendor;
	readonly items: readonly string[];
}

/** Batch-to-venue seating allocation (e.g. hostel vs college lunch split). */
export interface MessMealLocationDetail {
	readonly mealDate: string;
	readonly mealSlot: MealSlot;
	readonly hostelBatches: readonly string[];
	readonly collegeBatches: readonly string[];
	readonly note: string | null;
}

export interface MessMealTimingExtension {
	readonly mealDate: string;
	readonly mealSlot: MealSlot;
	readonly targetVendor: Vendor | null;
	readonly extendedTimings: string;
}

/** Live dish substitution, addition, cancellation, full replacement, or meal swap. */
export interface MessMealChange {
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly targetVendor: Vendor | null;
	readonly changeType: MealChangeType;
	readonly affectedItem: string;
	readonly originalItem: string | null;
}

/** Composite aggregate returned by MessRepositoryPort after applying announcement overlays. */
export interface ResolvedMealInfo {
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null; // Null for full-day multi-slot queries
	readonly meals: readonly MessMeal[];
	readonly locationDetail: MessMealLocationDetail | null;
	readonly timingExtensions: readonly MessMealTimingExtension[];
	readonly mealChanges: readonly MessMealChange[];
}

/**
 * Evaluates whether a requested meal slot has already concluded relative to `now` (IST).
 * Exact cutoff minutes (09:30, 14:30, 21:30 IST) are treated as still active.
 */
export function isMealEnded(mealDate: string, mealSlot: MealSlot, now: Date): boolean {
	if (!isValidISODate(mealDate)) {
		throw new RangeError("Expected a valid ISO mealDate.");
	}
	const todayIST = getISTISODate(now);
	if (mealDate < todayIST) {
		return true;
	}
	if (mealDate > todayIST) {
		return false;
	}

	const currentMinutes = getISTMinutesSinceMidnight(now);
	return currentMinutes > MEAL_CUTOFF_MINUTES_IST[mealSlot];
}

/**
 * Resolves the active upcoming meal slot deterministically against standard closing hours.
 * After 21:30 IST, rolls over to tomorrow's breakfast.
 */
export function getNextUpcomingMealSlot(now: Date): {
	readonly mealDate: string;
	readonly mealSlot: MealSlot;
} {
	const currentMinutes = getISTMinutesSinceMidnight(now);
	const todayIST = getISTISODate(now);

	if (currentMinutes <= MEAL_CUTOFF_MINUTES_IST.breakfast) {
		return { mealDate: todayIST, mealSlot: "breakfast" };
	}
	if (currentMinutes <= MEAL_CUTOFF_MINUTES_IST.lunch) {
		return { mealDate: todayIST, mealSlot: "lunch" };
	}
	if (currentMinutes <= MEAL_CUTOFF_MINUTES_IST.dinner) {
		return { mealDate: todayIST, mealSlot: "dinner" };
	}
	return { mealDate: shiftISODate(todayIST, 1), mealSlot: "breakfast" };
}
