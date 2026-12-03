/**
 * Pure domain types and validators for structured mess announcement JSONB payloads
 * (`location_split`, `timing_adjustment`, `dish_update`, `meal_swap`).
 * Enforces zero external runtime dependencies inside `src/core/`.
 */

import type { MealSlot } from "./MessMeal";
import {
	BatchTokenNormalizer,
	normalizeBatchToken,
	parseBatchToken,
} from "../services/BatchTokenNormalizer";

export { BatchTokenNormalizer, normalizeBatchToken, parseBatchToken };

export interface LocationSplitPayload {
	hostelBatches: string[];
	collegeBatches: string[];
	note: string | null;
}

export interface TimingAdjustmentPayload {
	opensAt: string | null;
	closesAt: string | null;
	reason: string | null;
}

export type DishUpdatePayload =
	| { changeType: "replacement"; originalItem: string; newItem: string }
	| { changeType: "addition"; addedItem: string }
	| { changeType: "cancellation"; cancelledItem: string }
	| { changeType: "full_replacement"; items: string[] };

export interface MealSwapPayload {
	peerDate: string;
	peerSlot: MealSlot;
	reason: string | null;
}

export type MessAnnouncementType =
	"location_split" | "timing_adjustment" | "dish_update" | "meal_swap";

export type AnnouncementDetails =
	LocationSplitPayload | TimingAdjustmentPayload | DishUpdatePayload | MealSwapPayload;

const TIME_24H_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const VALID_SLOTS = new Set<MealSlot>(["breakfast", "lunch", "dinner"]);

function asRecord(raw: unknown, label: string): Record<string, unknown> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new Error(`Invalid ${label} payload: expected object`);
	}
	return raw as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, field: string): string {
	if (typeof value !== "string") {
		throw new Error(`${field} must be a non-empty string`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) {
		throw new Error(`${field} must be a non-empty string`);
	}
	return trimmed;
}

function parseOptionalNote(value: unknown, field: string): string | null {
	if (value === undefined || value === null) return null;
	return requireNonEmptyString(value, field);
}

function parseTime24h(value: unknown, field: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string" || !TIME_24H_REGEX.test(value)) {
		throw new Error(`Invalid ${field} time format (expected HH:mm)`);
	}
	return value;
}

/** Validates and normalizes a `location_split` announcement payload. */
export function parseLocationSplitPayload(raw: unknown): LocationSplitPayload {
	const obj = asRecord(raw, "location_split");
	if (!Array.isArray(obj.hostelBatches) || !Array.isArray(obj.collegeBatches)) {
		throw new Error("location_split requires hostelBatches and collegeBatches arrays");
	}
	const hostelBatches = obj.hostelBatches.map(parseBatchToken);
	const collegeBatches = obj.collegeBatches.map(parseBatchToken);
	if (hostelBatches.length === 0 && collegeBatches.length === 0) {
		throw new Error("At least one venue must contain batch assignments");
	}
	if (hostelBatches.includes("ALL_BATCHES") && collegeBatches.includes("ALL_BATCHES")) {
		throw new Error("Cannot allocate ALL_BATCHES to both hostel and college simultaneously");
	}
	return {
		hostelBatches,
		collegeBatches,
		note: parseOptionalNote(obj.note, "note"),
	};
}

/** Validates a `timing_adjustment` announcement payload. */
export function parseTimingAdjustmentPayload(raw: unknown): TimingAdjustmentPayload {
	const obj = asRecord(raw, "timing_adjustment");
	const opensAt = parseTime24h(obj.opensAt, "opensAt");
	const closesAt = parseTime24h(obj.closesAt, "closesAt");
	if (opensAt === null && closesAt === null) {
		throw new Error("At least one of opensAt or closesAt must be specified for timing adjustments");
	}
	if (opensAt !== null && closesAt !== null && closesAt <= opensAt) {
		throw new Error("closesAt must be chronologically after opensAt");
	}
	return {
		opensAt,
		closesAt,
		reason: parseOptionalNote(obj.reason, "reason"),
	};
}

/** Validates a discriminated `dish_update` announcement payload. */
export function parseDishUpdatePayload(raw: unknown): DishUpdatePayload {
	const obj = asRecord(raw, "dish_update");
	switch (obj.changeType) {
		case "replacement": {
			const originalItem = requireNonEmptyString(obj.originalItem, "Original item");
			const newItem = requireNonEmptyString(obj.newItem, "New item");
			if (originalItem.toLowerCase() === newItem.toLowerCase()) {
				throw new Error("New item cannot be identical to original item");
			}
			return { changeType: "replacement", originalItem, newItem };
		}
		case "addition":
			return {
				changeType: "addition",
				addedItem: requireNonEmptyString(obj.addedItem, "addedItem"),
			};
		case "cancellation":
			return {
				changeType: "cancellation",
				cancelledItem: requireNonEmptyString(obj.cancelledItem, "cancelledItem"),
			};
		case "full_replacement": {
			if (!Array.isArray(obj.items) || obj.items.length === 0) {
				throw new Error("Full replacement must have at least one dish");
			}
			const items = obj.items.map((item) => requireNonEmptyString(item, "items[]"));
			return { changeType: "full_replacement", items };
		}
		default:
			throw new Error(`Unsupported dish_update changeType: ${String(obj.changeType)}`);
	}
}

/** Validates a `meal_swap` announcement payload. */
export function parseMealSwapPayload(raw: unknown): MealSwapPayload {
	const obj = asRecord(raw, "meal_swap");
	if (typeof obj.peerDate !== "string" || !ISO_DATE_REGEX.test(obj.peerDate)) {
		throw new Error("peerDate must be YYYY-MM-DD");
	}
	if (typeof obj.peerSlot !== "string" || !VALID_SLOTS.has(obj.peerSlot as MealSlot)) {
		throw new Error(`Invalid peerSlot: ${String(obj.peerSlot)}`);
	}
	return {
		peerDate: obj.peerDate,
		peerSlot: obj.peerSlot as MealSlot,
		reason: parseOptionalNote(obj.reason, "reason"),
	};
}
