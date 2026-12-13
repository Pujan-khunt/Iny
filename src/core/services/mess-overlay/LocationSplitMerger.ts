/**
 * Pure chronological merger for `location_split` mess announcements.
 * Full splits (both venues specified) reset prior state; partial single-venue overrides
 * update their target venue and demote `ALL_BATCHES` on the peer venue to `ALL_OTHER_BATCHES`.
 */
import type { LocationSplitPayload } from "../../entities/MessAnnouncement";
import type { MealSlot, MessMealLocationDetail } from "../../entities/MessMeal";
import { ALL_BATCHES_TOKEN, ALL_OTHER_BATCHES_TOKEN } from "../../utils/BatchTokens";

export interface LocationSplitEntry {
	readonly id: number;
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly ingestedAt: Date;
	readonly details: LocationSplitPayload;
}

interface VenueSplitState {
	hostelBatches: string[];
	collegeBatches: string[];
}

function isSentinelBatch(batch: string): boolean {
	return batch === ALL_BATCHES_TOKEN || batch === ALL_OTHER_BATCHES_TOKEN;
}

function mergeConcreteBatches(existing: readonly string[], incoming: readonly string[]): string[] {
	// Strip sentinels because MessCardRenderer collapses any array containing ALL_OTHER_BATCHES into a single label.
	const result = existing.filter((batch) => !isSentinelBatch(batch));
	const seen = new Set(result.map((b) => b.toLowerCase()));
	for (const batch of incoming) {
		if (!seen.has(batch.toLowerCase())) {
			seen.add(batch.toLowerCase());
			result.push(batch);
		}
	}
	return result;
}

function removeMovedBatches(
	peerBatches: readonly string[],
	movedBatches: readonly string[],
): string[] {
	const movedSet = new Set(movedBatches.map((b) => b.toLowerCase()));
	return peerBatches
		.map((batch) => (batch === ALL_BATCHES_TOKEN ? ALL_OTHER_BATCHES_TOKEN : batch))
		.filter((batch) => !movedSet.has(batch.toLowerCase()));
}

function applySingleVenueOverride(
	targetBatches: readonly string[],
	peerBatches: readonly string[],
	incomingBatches: readonly string[],
): { readonly target: string[]; readonly peer: string[]; readonly resetAllBatches: boolean } {
	if (incomingBatches.includes(ALL_BATCHES_TOKEN)) {
		return {
			target: [ALL_BATCHES_TOKEN],
			peer: [],
			resetAllBatches: true,
		};
	}
	return {
		target: mergeConcreteBatches(targetBatches, incomingBatches),
		peer: removeMovedBatches(peerBatches, incomingBatches),
		resetAllBatches: false,
	};
}

/**
 * Chronologically merges `location_split` announcements for a meal into one `MessMealLocationDetail`.
 */
export function mergeLocationSplits(
	splits: readonly LocationSplitEntry[],
	fallbackSlot: MealSlot = "lunch",
): MessMealLocationDetail | null {
	if (splits.length === 0) {
		return null;
	}

	const ordered = [...splits].sort(
		(a, b) => a.ingestedAt.getTime() - b.ingestedAt.getTime() || a.id - b.id,
	);

	const state: VenueSplitState = {
		hostelBatches: [],
		collegeBatches: [],
	};
	let latestNote: string | null = null;
	let latestSlot: MealSlot = fallbackSlot;

	for (const entry of ordered) {
		const payload = entry.details;
		if (entry.mealSlot) {
			latestSlot = entry.mealSlot;
		}
		const hasHostel = payload.hostelBatches.length > 0;
		const hasCollege = payload.collegeBatches.length > 0;

		if (hasHostel && hasCollege) {
			state.hostelBatches = [...payload.hostelBatches];
			state.collegeBatches = [...payload.collegeBatches];
			// Full splits and ALL_BATCHES resets replace prior state outright, clearing stale notes too.
			latestNote = payload.note;
			continue;
		}

		if (hasHostel) {
			const updated = applySingleVenueOverride(
				state.hostelBatches,
				state.collegeBatches,
				payload.hostelBatches,
			);
			state.hostelBatches = updated.target;
			state.collegeBatches = updated.peer;
			if (updated.resetAllBatches) {
				latestNote = payload.note;
				continue;
			}
		} else if (hasCollege) {
			const updated = applySingleVenueOverride(
				state.collegeBatches,
				state.hostelBatches,
				payload.collegeBatches,
			);
			state.collegeBatches = updated.target;
			state.hostelBatches = updated.peer;
			if (updated.resetAllBatches) {
				latestNote = payload.note;
				continue;
			}
		}

		// Partial concrete updates keep any prior note unless the update supplies a new one.
		if (payload.note !== null) {
			latestNote = payload.note;
		}
	}

	const lastEntry = ordered[ordered.length - 1];
	return {
		mealDate: lastEntry.mealDate,
		mealSlot: latestSlot,
		hostelBatches: state.hostelBatches,
		collegeBatches: state.collegeBatches,
		note: latestNote,
	};
}
