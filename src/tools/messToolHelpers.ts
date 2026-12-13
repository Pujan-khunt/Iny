/**
 * Shared argument schemas, IST meal-target resolution, and default-vendor
 * lookup helpers used by read-only mess query and card tools.
 */

import { z } from "zod";
import { type MealSlot, type Vendor, getNextUpcomingMealSlot } from "../core/entities/MessMeal";
import type { UserIdentityPort } from "../core/ports/UserIdentityPort";
import { getISTISODate, isValidISODate } from "../core/utils/Temporal";

const DEFAULT_VENDOR: Vendor = "cheftalk_regular";

export function createMealDateSchema(description: string) {
	return z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/, "Must be ISO YYYY-MM-DD")
		.refine(isValidISODate, "Must be a valid calendar date in YYYY-MM-DD format")
		.optional()
		.describe(description);
}

export async function resolveUserDefaultVendor(
	userIdentity: UserIdentityPort,
	userId: number,
): Promise<Vendor> {
	return (await userIdentity.getDefaultVendor(userId)) ?? DEFAULT_VENDOR;
}

export function resolveMealTarget(
	mealDate: string | undefined,
	mealSlot: MealSlot | "all" | "upcoming",
	now: Date,
): { readonly targetDate: string; readonly targetSlot?: MealSlot } {
	if (mealSlot === "upcoming") {
		const upcoming = getNextUpcomingMealSlot(now);
		const targetDate = mealDate ?? upcoming.mealDate;
		const targetSlot =
			!mealDate || mealDate === upcoming.mealDate ? upcoming.mealSlot : "breakfast";
		return { targetDate, targetSlot };
	}

	const targetDate = mealDate ?? getISTISODate(now);
	if (mealSlot === "all") {
		return { targetDate, targetSlot: undefined };
	}
	return { targetDate, targetSlot: mealSlot };
}
