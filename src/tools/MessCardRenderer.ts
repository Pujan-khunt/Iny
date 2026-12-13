/**
 * Pure WhatsApp-Markdown card formatters for resolved mess menus and empty notices.
 * Produces deterministic, em-dash-free WhatsApp text from `ResolvedMealInfo` domain data.
 */

import {
	MEAL_SLOTS,
	type MealSlot,
	type MessMealChange,
	type MessMealLocationDetail,
	type MessMealTimingExtension,
	type ResolvedMealInfo,
	VENDORS,
	type Vendor,
	isMealEnded,
} from "../core/entities/MessMeal";
import { formatNaturalDate, isValidISODate } from "../core/utils/Temporal";

interface RenderMultiVendorSlotDigestParams {
	readonly info: ResolvedMealInfo;
	readonly now: Date;
}

interface RenderSingleVendorSlotDetailParams {
	readonly info: ResolvedMealInfo;
	readonly vendor: Vendor;
	readonly now: Date;
	readonly userDefaultVendor?: Vendor;
}

interface RenderSingleVendorFullDayDigestParams {
	readonly info: ResolvedMealInfo;
	readonly vendor: Vendor;
	readonly now: Date;
}

interface RenderEmptyNoticeParams {
	readonly mealDate: string;
	readonly now: Date;
	readonly vendor?: Vendor;
	readonly mealSlot?: MealSlot;
	readonly activeUpdates?: readonly MessMealChange[];
}

export const VENDOR_DISPLAY_NAMES: Readonly<Record<Vendor, string>> = {
	cheftalk_regular: "Cheftalk",
	cheftalk_jain: "Cheftalk Jain",
	tcb: "TCB",
};

const VENDOR_EMOJIS: Readonly<Record<Vendor, string>> = {
	cheftalk_regular: "🍛",
	cheftalk_jain: "🥗",
	tcb: "☕",
};

const SLOT_DISPLAY_NAMES: Readonly<Record<MealSlot, string>> = {
	breakfast: "Breakfast",
	lunch: "Lunch",
	dinner: "Dinner",
};

const SLOT_EMOJIS: Readonly<Record<MealSlot, string>> = {
	breakfast: "🌅",
	lunch: "🍛",
	dinner: "🌙",
};

function sanitizeWhatsAppText(input: string): string {
	return input
		.replace(/^#{1,6}\s*/gm, "")
		.replace(/\*\*(.*?)\*\*/g, "*$1*")
		.replace(/^[-*]\s+/gm, "• ")
		.replace(/_/g, " ")
		.replace(/[`~]/g, "")
		.replace(/[ \t]+/g, " ")
		.trim();
}

function formatCardHeader(title: string, dateStr: string, isEnded: boolean, now: Date): string {
	const formattedDate = formatNaturalDate(dateStr, now);
	const endedTag = isEnded ? " *(Ended)*" : "";
	return `🍽️ *${title}*${endedTag}\n📅 ${formattedDate}`;
}

function formatDishBullets(items: readonly string[]): string {
	return items.map((item) => `• ${sanitizeWhatsAppText(item)}`).join("\n");
}

function formatBannerSection(
	icon: string,
	heading: string,
	lines: readonly string[],
): string | null {
	if (lines.length === 0) {
		return null;
	}
	if (lines.length === 1) {
		return `${icon} *${heading}:* ${lines[0]}`;
	}
	return `${icon} *${heading}:*\n${lines.map((line) => `• ${line}`).join("\n")}`;
}

function filterForVendor<T extends { readonly targetVendor: Vendor | null }>(
	items: readonly T[],
	vendor?: Vendor,
): readonly T[] {
	if (!vendor) {
		return items;
	}
	return items.filter((item) => item.targetVendor === vendor || item.targetVendor === null);
}

function formatSingleChange(change: MessMealChange): string {
	const rawAffected = change.affectedItem.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (match) =>
		isValidISODate(match) ? formatNaturalDate(match) : match,
	);
	const affected = sanitizeWhatsAppText(rawAffected);
	const vendorSuffix = change.targetVendor
		? ` at ${VENDOR_DISPLAY_NAMES[change.targetVendor]}`
		: "";

	switch (change.changeType) {
		case "replacement": {
			const original = change.originalItem ? sanitizeWhatsAppText(change.originalItem) : null;
			return original
				? `${affected} replacing ${original}${vendorSuffix}`
				: `${affected} replaced${vendorSuffix}`;
		}
		case "full_replacement":
			return `Menu replaced with ${affected}${vendorSuffix}`;
		case "meal_swap":
			return `Swapped with ${affected}${vendorSuffix}`;
		case "addition":
			return `${affected} added${vendorSuffix}`;
		case "cancellation":
			return `${affected} cancelled${vendorSuffix}`;
	}
}

function renderActiveUpdatesBanner(changes: readonly MessMealChange[]): string | null {
	return formatBannerSection("📢", "Active Updates", changes.map(formatSingleChange));
}

function formatSingleTimingExtension(extension: MessMealTimingExtension): string {
	const text = sanitizeWhatsAppText(extension.extendedTimings);
	if (extension.targetVendor) {
		return `${text} (${VENDOR_DISPLAY_NAMES[extension.targetVendor]})`;
	}
	return text;
}

function renderTimingExtensionsSection(
	extensions: readonly MessMealTimingExtension[],
): string | null {
	return formatBannerSection("⏰", "Timings", extensions.map(formatSingleTimingExtension));
}

function formatBatchList(batches: readonly string[]): string {
	if (batches.some((b) => b === "ALL_BATCHES" || b.toLowerCase() === "all batches")) {
		return "All batches";
	}
	if (batches.some((b) => b === "ALL_OTHER_BATCHES" || b.toLowerCase() === "all other batches")) {
		return "All other batches";
	}
	return batches.map((b) => sanitizeWhatsAppText(b).replace(/^batches?\s+/i, "")).join(", ");
}

function renderLocationSection(
	detail: MessMealLocationDetail | null,
	isFullDay = false,
): string | null {
	if (!detail) {
		return null;
	}

	const prefix = isFullDay ? "📍 *Lunch Location:*" : "📍 *Location:*";
	const hasHostel = detail.hostelBatches.length > 0;
	const hasCollege = detail.collegeBatches.length > 0;
	const trimmedNote = detail.note?.trim();
	const noteText = trimmedNote ? sanitizeWhatsAppText(trimmedNote) : null;

	if (hasCollege !== hasHostel) {
		const venue = hasCollege ? "College" : "Hostel";
		const batches = formatBatchList(hasCollege ? detail.collegeBatches : detail.hostelBatches);
		const noteSuffix = noteText ? `: ${noteText}` : "";
		return `${prefix} ${venue} (${batches})${noteSuffix}`;
	}

	if (hasHostel && hasCollege) {
		const hostelStr = formatBatchList(detail.hostelBatches);
		const collegeStr = formatBatchList(detail.collegeBatches);
		const noteLine = noteText ? `\n• *Note:* ${noteText}` : "";
		return `${prefix}\n• *Hostel:* ${hostelStr}\n• *College:* ${collegeStr}${noteLine}`;
	}

	return noteText ? `${prefix} ${noteText}` : null;
}

function buildHeaderWithBanners(
	header: string,
	changes: readonly MessMealChange[],
	extensions: readonly MessMealTimingExtension[],
): string {
	const banners = [
		renderActiveUpdatesBanner(changes),
		renderTimingExtensionsSection(extensions),
	].filter((banner): banner is string => banner !== null);

	return banners.length > 0 ? `${header}\n${banners.join("\n")}` : header;
}

function renderFullDayVendorSlots(info: ResolvedMealInfo, vendor: Vendor, now: Date): string[] {
	return MEAL_SLOTS.map((slot) => {
		const meal = info.meals.find((m) => m.mealSlot === slot && m.vendor === vendor);
		const slotEnded = isMealEnded(info.mealDate, slot, now);
		const slotName = SLOT_DISPLAY_NAMES[slot];
		const title = slotEnded ? `*${slotName}* *(Ended):*` : `*${slotName}:*`;
		const body = meal && meal.items.length > 0 ? formatDishBullets(meal.items) : "• Not available";
		return `${SLOT_EMOJIS[slot]} ${title}\n${body}`;
	});
}

/** Renders a multi-vendor digest card for a single meal slot. */
export function renderMultiVendorSlotDigest({
	info,
	now,
}: RenderMultiVendorSlotDigestParams): string {
	const slotName = info.mealSlot ? SLOT_DISPLAY_NAMES[info.mealSlot] : "Meal";
	const hasEnded = info.mealSlot ? isMealEnded(info.mealDate, info.mealSlot, now) : false;
	const header = formatCardHeader(`${slotName} Menu`, info.mealDate, hasEnded, now);
	const sections: string[] = [
		buildHeaderWithBanners(header, info.mealChanges, info.timingExtensions),
	];

	for (const vendor of VENDORS) {
		const meal = info.meals.find((m) => m.vendor === vendor);
		if (meal && meal.items.length > 0) {
			sections.push(
				`${VENDOR_EMOJIS[vendor]} *${VENDOR_DISPLAY_NAMES[vendor]}:*\n${formatDishBullets(meal.items)}`,
			);
		}
	}

	if (info.mealSlot === "lunch") {
		const loc = renderLocationSection(info.locationDetail, false);
		if (loc) sections.push(loc);
	}

	return sections.join("\n\n");
}

/** Renders a single-vendor detail card for one meal slot, with an optional default-switch tip. */
export function renderSingleVendorSlotDetail({
	info,
	vendor,
	now,
	userDefaultVendor,
}: RenderSingleVendorSlotDetailParams): string {
	const slotName = info.mealSlot ? SLOT_DISPLAY_NAMES[info.mealSlot] : "Meal";
	const vendorName = VENDOR_DISPLAY_NAMES[vendor];
	const hasEnded = info.mealSlot ? isMealEnded(info.mealDate, info.mealSlot, now) : false;
	const header = formatCardHeader(`${vendorName} ${slotName}`, info.mealDate, hasEnded, now);

	const sections: string[] = [
		buildHeaderWithBanners(
			header,
			filterForVendor(info.mealChanges, vendor),
			filterForVendor(info.timingExtensions, vendor),
		),
	];

	const meal = info.meals.find((m) => m.vendor === vendor);
	if (meal && meal.items.length > 0) {
		sections.push(formatDishBullets(meal.items));
	}

	if (info.mealSlot === "lunch") {
		const loc = renderLocationSection(info.locationDetail, false);
		if (loc) sections.push(loc);
	}

	if (userDefaultVendor && userDefaultVendor !== vendor) {
		sections.push(`_Tip: Say "set default to ${vendorName}" to make this your default vendor._`);
	}

	return sections.join("\n\n");
}

/** Renders a single-vendor full-day card across breakfast, lunch, and dinner. */
export function renderSingleVendorFullDayDigest({
	info,
	vendor,
	now,
}: RenderSingleVendorFullDayDigestParams): string {
	const vendorName = VENDOR_DISPLAY_NAMES[vendor];
	const header = formatCardHeader(`${vendorName} Full Day Menu`, info.mealDate, false, now);
	const sections: string[] = [
		buildHeaderWithBanners(
			header,
			filterForVendor(info.mealChanges, vendor),
			filterForVendor(info.timingExtensions, vendor),
		),
		...renderFullDayVendorSlots(info, vendor, now),
	];

	const loc = renderLocationSection(info.locationDetail, true);
	if (loc) sections.push(loc);

	return sections.join("\n\n");
}

/** Formats a deterministic notice when no menu data is loaded for the queried date, vendor, or slot. */
export function renderEmptyNotice({
	mealDate,
	now,
	vendor,
	mealSlot,
	activeUpdates,
}: RenderEmptyNoticeParams): string {
	const vendorLabel = vendor ? VENDOR_DISPLAY_NAMES[vendor] : "the mess";
	const slotLabel = mealSlot ? ` ${mealSlot}` : "";
	const formattedDate = formatNaturalDate(mealDate, now);
	const notice = `ℹ️ No menu data is currently loaded for ${vendorLabel}${slotLabel} on ${formattedDate}.`;
	const banner = activeUpdates
		? renderActiveUpdatesBanner(filterForVendor(activeUpdates, vendor))
		: null;
	return banner ? `${notice}\n\n${banner}` : notice;
}
