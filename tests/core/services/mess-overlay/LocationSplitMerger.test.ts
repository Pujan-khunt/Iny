/**
 * Unit tests for chronological location-split announcement merging.
 */
import { describe, expect, it } from "vitest";
import type { LocationSplitPayload } from "../../../../src/core/entities/MessAnnouncement";
import type { MealSlot } from "../../../../src/core/entities/MessMeal";
import {
	mergeLocationSplits,
	type LocationSplitEntry,
} from "../../../../src/core/services/mess-overlay/LocationSplitMerger";

const BASE_TIME = new Date("2026-10-28T06:00:00Z");

function makeSplit(
	id: number,
	details: LocationSplitPayload,
	overrides: { readonly mealSlot?: MealSlot | null; readonly ingestedAt?: Date } = {},
): LocationSplitEntry {
	return {
		id,
		mealDate: "2026-10-28",
		mealSlot: overrides.mealSlot === undefined ? "lunch" : overrides.mealSlot,
		ingestedAt: overrides.ingestedAt ?? new Date(BASE_TIME.getTime() + id * 60_000),
		details,
	};
}

describe("mergeLocationSplits", () => {
	it("returns null when no location splits exist", () => {
		expect(mergeLocationSplits([])).toBeNull();
	});

	it("demotes ALL_BATCHES to ALL_OTHER_BATCHES on partial peer override and merges concrete batches", () => {
		const merged = mergeLocationSplits([
			makeSplit(1, { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null }),
			makeSplit(2, { hostelBatches: [], collegeBatches: ["BBA 2025"], note: "Lab session" }),
			makeSplit(3, {
				hostelBatches: [],
				collegeBatches: ["MBA 2024", "bba 2025"],
				note: null,
			}),
		]);

		expect(merged).toEqual({
			mealDate: "2026-10-28",
			mealSlot: "lunch",
			hostelBatches: ["ALL_OTHER_BATCHES"],
			collegeBatches: ["BBA 2025", "MBA 2024"],
			note: "Lab session",
		});
	});

	it("sorts unsorted entries by ingestedAt and id before merging", () => {
		const sharedTime = new Date("2026-10-28T07:00:00Z");
		const merged = mergeLocationSplits([
			makeSplit(
				2,
				{ hostelBatches: [], collegeBatches: ["2029 B"], note: "Later same-ts" },
				{ ingestedAt: sharedTime },
			),
			makeSplit(
				1,
				{ hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null },
				{ ingestedAt: sharedTime },
			),
		]);

		expect(merged?.hostelBatches).toEqual(["ALL_OTHER_BATCHES"]);
		expect(merged?.collegeBatches).toEqual(["2029 B"]);
		expect(merged?.note).toBe("Later same-ts");
	});

	it("resets prior state on full split and clears peer on partial ALL_BATCHES override for either venue", () => {
		const hostelReset = mergeLocationSplits([
			makeSplit(1, { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: "Old note" }),
			makeSplit(2, {
				hostelBatches: ["B.Tech 2025"],
				collegeBatches: ["MBA 2024"],
				note: "Fresh split",
			}),
			makeSplit(3, { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null }),
		]);

		expect(hostelReset?.hostelBatches).toEqual(["ALL_BATCHES"]);
		expect(hostelReset?.collegeBatches).toEqual([]);
		expect(hostelReset?.note).toBeNull();

		const collegeReset = mergeLocationSplits([
			makeSplit(1, { hostelBatches: ["2028 A"], collegeBatches: ["2029 A"], note: "Split" }),
			makeSplit(2, { hostelBatches: [], collegeBatches: ["ALL_BATCHES"], note: null }),
		]);

		expect(collegeReset?.hostelBatches).toEqual([]);
		expect(collegeReset?.collegeBatches).toEqual(["ALL_BATCHES"]);
		expect(collegeReset?.note).toBeNull();
	});

	it("moves concrete batches from college to hostel and strips sentinels when concrete batches target a venue", () => {
		const merged = mergeLocationSplits([
			makeSplit(1, { hostelBatches: ["2028 A"], collegeBatches: ["2029 A", "2029 B"], note: null }),
			makeSplit(2, { hostelBatches: ["2029 a"], collegeBatches: [], note: "Moved back" }),
		]);

		expect(merged?.hostelBatches).toEqual(["2028 A", "2029 a"]);
		expect(merged?.collegeBatches).toEqual(["2029 B"]);
		expect(merged?.note).toBe("Moved back");

		const sentinelStripped = mergeLocationSplits([
			makeSplit(1, { hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null }),
			makeSplit(2, { hostelBatches: [], collegeBatches: ["2029 A"], note: null }),
			makeSplit(3, { hostelBatches: ["2028 A"], collegeBatches: [], note: null }),
		]);
		expect(sentinelStripped?.hostelBatches).toEqual(["2028 A"]);
	});

	it("uses fallbackSlot when every location split has mealSlot: null and ignores empty-both entries", () => {
		const merged = mergeLocationSplits(
			[
				makeSplit(
					1,
					{ hostelBatches: ["ALL_BATCHES"], collegeBatches: [], note: null },
					{ mealSlot: null },
				),
				makeSplit(2, { hostelBatches: [], collegeBatches: [], note: null }, { mealSlot: null }),
			],
			"dinner",
		);
		expect(merged?.mealSlot).toBe("dinner");
		expect(merged?.hostelBatches).toEqual(["ALL_BATCHES"]);
	});
});
