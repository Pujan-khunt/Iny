/**
 * Pure domain resolver for applying meal announcements over active base menus.
 * Handles meal swaps, dish updates, timing adjustments, and incremental location splits
 * without any external runtime dependencies.
 */
import type {
	AnnouncementDetails,
	DishUpdatePayload,
	LocationSplitPayload,
	MealSwapPayload,
	MessAnnouncementType,
	TimingAdjustmentPayload,
} from "../entities/MessAnnouncementEntity";
import type {
	MealSlot,
	MessMeal,
	MessMealChange,
	MessMealLocationDetail,
	MessMealTimingExtension,
	ResolvedMealInfo,
	Vendor,
} from "../entities/MessMeal";

const ALL_BATCHES_SENTINEL = "ALL_BATCHES";
const ALL_OTHER_BATCHES_SENTINEL = "ALL_OTHER_BATCHES";
const MIN_SUBSTRING_MATCH_LENGTH = 4;
const MIN_TOKEN_OVERLAP_SCORE = 0.65;

export interface MessAnnouncementRecord {
	readonly id: number;
	readonly messageId: string | null;
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly vendor: Vendor | null;
	readonly announcementType: MessAnnouncementType;
	readonly details: AnnouncementDetails;
	readonly ingestedAt: Date;
}

export interface OverlayResolutionInput {
	readonly mealDate: string;
	readonly mealSlot: MealSlot | null;
	readonly vendor: Vendor | null;
	readonly baseMeals: readonly MessMeal[];
	readonly announcements: readonly MessAnnouncementRecord[];
	readonly peerMealsBySlot?: ReadonlyMap<string, readonly MessMeal[]>;
}

interface MutableMessMeal {
	readonly id: number;
	readonly mealDate: string;
	readonly mealSlot: MealSlot;
	readonly vendor: Vendor;
	items: string[];
	readonly sourceMessageId?: string | null;
	readonly ingestedAt: Date;
}

export function toPeerSlotKey(mealDate: string, mealSlot: MealSlot): string {
	return `${mealDate}:${mealSlot}`;
}

const PORTION_ANNOTATION_REGEX =
	/\(?\s*(?:-\s*)?\b\d+\s*(?:pcs?|ps|pieces?|servings?|nos?|cups?|plates?|bowls?|slices?|eggs?)\b\s*\)?/gi;

const DISH_TOKEN_CANONICAL_MAP: Readonly<Record<string, string>> = {
	mutter: "matar",
	mattar: "matar",
	panner: "paneer",
	panir: "paneer",
	dhal: "dal",
	daal: "dal",
	chhole: "chole",
	bhature: "bhatura",
	bathura: "bhatura",
	bhathura: "bhatura",
	puri: "poori",
	parantha: "paratha",
	sheera: "shira",
	mendu: "medu",
	wada: "vada",
	uttappa: "uttapam",
	utappam: "uttapam",
	uthappam: "uttapam",
	sambhar: "sambar",
	briyani: "biryani",
	biriyani: "biryani",
	pulav: "pulao",
	channa: "chana",
	raitha: "raita",
	khir: "kheer",
};

function stripPortionAnnotations(text: string): string {
	const stripped = text.replace(PORTION_ANNOTATION_REGEX, " ").trim();
	return stripped.length > 0 ? stripped : text;
}

function normalizeDishText(text: string): string {
	return stripPortionAnnotations(text)
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

function tokenizeDishText(normalized: string): Set<string> {
	const tokens = new Set<string>();
	for (const part of normalized.split(" ")) {
		if (part.length > 0) {
			tokens.add(part);
		}
	}
	return tokens;
}

function canonicalizeDishToken(token: string): string {
	const mapped = DISH_TOKEN_CANONICAL_MAP[token] ?? token;
	return mapped
		.replace(/chh/g, "ch")
		.replace(/bh/g, "b")
		.replace(/dh/g, "d")
		.replace(/gh/g, "g")
		.replace(/kh/g, "k")
		.replace(/ph/g, "f")
		.replace(/th/g, "t")
		.replace(/([a-z])\1+/g, "$1");
}

function levenshteinDistance(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	let prev = Array.from({ length: n + 1 }, (_, j) => j);
	for (let i = 1; i <= m; i++) {
		const curr = [i];
		for (let j = 1; j <= n; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			curr.push(Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost));
		}
		prev = curr;
	}
	return prev[n];
}

function areTokensFuzzyMatch(a: string, b: string): boolean {
	if (a === b) {
		return true;
	}
	return Math.min(a.length, b.length) >= 5 && levenshteinDistance(a, b) <= 1;
}

function computeFuzzyJaccardOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	const canonA = Array.from(new Set(Array.from(a, canonicalizeDishToken)));
	const canonB = Array.from(new Set(Array.from(b, canonicalizeDishToken)));
	if (canonA.length === 0 || canonB.length === 0) {
		return 0;
	}

	const usedB = new Set<number>();
	let intersection = 0;

	for (let i = 0; i < canonA.length; i++) {
		const exactIdx = canonB.findIndex((tok, j) => !usedB.has(j) && tok === canonA[i]);
		if (exactIdx !== -1) {
			usedB.add(exactIdx);
			intersection += 1;
		}
	}

	for (let i = 0; i < canonA.length; i++) {
		if (canonB.some((tok, j) => usedB.has(j) && tok === canonA[i])) {
			continue;
		}
		const fuzzyIdx = canonB.findIndex(
			(tok, j) => !usedB.has(j) && areTokensFuzzyMatch(canonA[i], tok),
		);
		if (fuzzyIdx !== -1) {
			usedB.add(fuzzyIdx);
			intersection += 1;
		}
	}

	const union = canonA.length + canonB.length - intersection;
	return union === 0 ? 0 : intersection / union;
}

/**
 * Finds the best matching dish index using normalized exact equality,
 * substring containment (>= 4 chars), or token Jaccard overlap (>= 0.65).
 */
export function findMatchingDishIndex(items: readonly string[], targetItem: string): number {
	const targetNorm = normalizeDishText(targetItem);
	if (targetNorm.length === 0) {
		return -1;
	}

	const normalizedItems = items.map(normalizeDishText);

	const exactIndex = normalizedItems.findIndex((norm) => norm === targetNorm);
	if (exactIndex !== -1) {
		return exactIndex;
	}

	let bestSubstringIdx = -1;
	let bestSubstringDelta = Number.POSITIVE_INFINITY;
	for (let i = 0; i < normalizedItems.length; i++) {
		const itemNorm = normalizedItems[i];
		const minLen = Math.min(itemNorm.length, targetNorm.length);
		if (minLen < MIN_SUBSTRING_MATCH_LENGTH) {
			continue;
		}
		if (itemNorm.includes(targetNorm) || targetNorm.includes(itemNorm)) {
			const delta = Math.abs(itemNorm.length - targetNorm.length);
			if (delta < bestSubstringDelta) {
				bestSubstringDelta = delta;
				bestSubstringIdx = i;
			}
		}
	}
	if (bestSubstringIdx !== -1) {
		return bestSubstringIdx;
	}

	const targetTokens = tokenizeDishText(targetNorm);
	let bestOverlapIdx = -1;
	let bestOverlapScore = 0;
	for (let i = 0; i < normalizedItems.length; i++) {
		const itemNorm = normalizedItems[i];
		if (itemNorm.length === 0) {
			continue;
		}
		const score = computeFuzzyJaccardOverlap(tokenizeDishText(itemNorm), targetTokens);
		if (score >= MIN_TOKEN_OVERLAP_SCORE && score > bestOverlapScore) {
			bestOverlapScore = score;
			bestOverlapIdx = i;
		}
	}

	return bestOverlapIdx;
}

function formatClockTime12h(clock24: string): string {
	const trimmed = clock24.trim();
	const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
	if (!match) {
		return trimmed;
	}
	const hours24 = Number.parseInt(match[1], 10);
	const minutes = match[2];
	if (Number.isNaN(hours24) || hours24 < 0 || hours24 > 23) {
		return trimmed;
	}
	const period = hours24 >= 12 ? "PM" : "AM";
	const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
	return `${hours12}:${minutes} ${period}`;
}

/**
 * Formats structured Gen-2 timing_adjustment JSONB payloads into concise 12-hour text.
 */
export function formatTimingAdjustment(payload: TimingAdjustmentPayload): string {
	const opens = payload.opensAt ? formatClockTime12h(payload.opensAt) : null;
	const closes = payload.closesAt ? formatClockTime12h(payload.closesAt) : null;
	const reason = payload.reason?.trim() || null;

	let timeLabel: string | null = null;
	if (opens && closes) {
		timeLabel = `${opens} - ${closes}`;
	} else if (opens) {
		timeLabel = `Opens at ${opens}`;
	} else if (closes) {
		timeLabel = `Open until ${closes}`;
	}

	if (timeLabel) {
		return reason ? `${timeLabel} (${reason})` : timeLabel;
	}
	return reason ?? "Timing adjusted";
}

function isSentinelBatch(batch: string): boolean {
	return batch === ALL_BATCHES_SENTINEL || batch === ALL_OTHER_BATCHES_SENTINEL;
}

function mergeConcreteBatches(existing: readonly string[], incoming: readonly string[]): string[] {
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
		.map((batch) => (batch === ALL_BATCHES_SENTINEL ? ALL_OTHER_BATCHES_SENTINEL : batch))
		.filter((batch) => !movedSet.has(batch.toLowerCase()));
}

/**
 * Chronologically merges multiple location_split announcements for the same day/slot.
 * Full splits (both venues specified) reset prior state; partial single-venue overrides
 * update their target venue and demote ALL_BATCHES on the peer venue to ALL_OTHER_BATCHES.
 */
export function mergeLocationSplits(
	announcements: readonly MessAnnouncementRecord[],
): MessMealLocationDetail | null {
	const locationAnnouncements = announcements.filter(
		(a) => a.announcementType === "location_split",
	);
	if (locationAnnouncements.length === 0) {
		return null;
	}

	let hostelBatches: string[] = [];
	let collegeBatches: string[] = [];
	let latestNote: string | null = null;
	let latestSlot: MealSlot = "lunch";

	for (const entry of locationAnnouncements) {
		const payload = entry.details as LocationSplitPayload;
		if (entry.mealSlot) {
			latestSlot = entry.mealSlot;
		}
		const hasHostel = payload.hostelBatches.length > 0;
		const hasCollege = payload.collegeBatches.length > 0;

		if (hasHostel && hasCollege) {
			hostelBatches = [...payload.hostelBatches];
			collegeBatches = [...payload.collegeBatches];
			latestNote = payload.note;
			continue;
		}

		if (hasHostel && !hasCollege) {
			if (payload.hostelBatches.includes(ALL_BATCHES_SENTINEL)) {
				hostelBatches = [ALL_BATCHES_SENTINEL];
				collegeBatches = [];
				latestNote = payload.note;
				continue;
			}
			hostelBatches = mergeConcreteBatches(hostelBatches, payload.hostelBatches);
			collegeBatches = removeMovedBatches(collegeBatches, payload.hostelBatches);
		} else if (hasCollege && !hasHostel) {
			if (payload.collegeBatches.includes(ALL_BATCHES_SENTINEL)) {
				collegeBatches = [ALL_BATCHES_SENTINEL];
				hostelBatches = [];
				latestNote = payload.note;
				continue;
			}
			collegeBatches = mergeConcreteBatches(collegeBatches, payload.collegeBatches);
			hostelBatches = removeMovedBatches(hostelBatches, payload.collegeBatches);
		}

		if (payload.note !== null) {
			latestNote = payload.note;
		}
	}

	const lastEntry = locationAnnouncements[locationAnnouncements.length - 1];
	return {
		id: lastEntry.id,
		mealDate: lastEntry.mealDate,
		mealSlot: latestSlot,
		hostelBatches,
		collegeBatches,
		note: latestNote,
		sourceMessageId: lastEntry.messageId,
		ingestedAt: lastEntry.ingestedAt,
	};
}

function capitalizeSlot(slot: MealSlot): string {
	return slot.charAt(0).toUpperCase() + slot.slice(1);
}

function collectSwapTargetVendors(
	announcement: MessAnnouncementRecord,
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
	swaps: readonly MessAnnouncementRecord[],
	input: OverlayResolutionInput,
	workingMeals: MutableMessMeal[],
	mealChanges: MessMealChange[],
): void {
	for (const announcement of swaps) {
		const details = announcement.details as MealSwapPayload;
		const targetSlot = announcement.mealSlot ?? input.mealSlot;
		if (!targetSlot) {
			continue;
		}

		const peerKey = toPeerSlotKey(details.peerDate, details.peerSlot);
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
						id: peerMeal.id,
						mealDate: input.mealDate,
						mealSlot: targetSlot,
						vendor: targetVendor,
						items: [...peerMeal.items],
						sourceMessageId: announcement.messageId ?? peerMeal.sourceMessageId ?? null,
						ingestedAt: peerMeal.ingestedAt,
					});
				}
			} else if (existingIdx !== -1) {
				// Sub-option 2A: omit stale pre-swap items until peer menu is ingested
				workingMeals.splice(existingIdx, 1);
			}
		}

		const reasonSuffix = details.reason ? ` (${details.reason})` : "";
		mealChanges.push({
			id: announcement.id,
			mealDate: announcement.mealDate,
			mealSlot: announcement.mealSlot,
			targetVendor: announcement.vendor,
			changeType: "meal_swap",
			affectedItem: `${capitalizeSlot(details.peerSlot)} menu from ${details.peerDate}${reasonSuffix}`,
			originalItem: `${capitalizeSlot(targetSlot)} menu`,
			sourceMessageId: announcement.messageId,
			ingestedAt: announcement.ingestedAt,
		});
	}
}

function applyDishUpdateAnnouncements(
	dishUpdates: readonly MessAnnouncementRecord[],
	workingMeals: MutableMessMeal[],
	mealChanges: MessMealChange[],
): void {
	for (const announcement of dishUpdates) {
		const details = announcement.details as DishUpdatePayload;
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
					id: announcement.id,
					mealDate: announcement.mealDate,
					mealSlot: announcement.mealSlot,
					targetVendor: announcement.vendor,
					changeType: "full_replacement",
					affectedItem: details.items.join(", "),
					originalItem: null,
					sourceMessageId: announcement.messageId,
					ingestedAt: announcement.ingestedAt,
				});
				break;
			}

			case "replacement": {
				let matchedAny = false;
				for (const meal of candidates) {
					const idx = findMatchingDishIndex(meal.items, details.originalItem);
					if (idx !== -1) {
						meal.items[idx] = details.newItem;
						matchedAny = true;
					}
				}
				// Unslotted replacements only produce a banner when matching the queried slot or when no base menu is loaded
				if (!isUnslotted || matchedAny || candidates.length === 0) {
					mealChanges.push({
						id: announcement.id,
						mealDate: announcement.mealDate,
						mealSlot: announcement.mealSlot,
						targetVendor: announcement.vendor,
						changeType: "replacement",
						affectedItem: details.newItem,
						originalItem: details.originalItem,
						sourceMessageId: announcement.messageId,
						ingestedAt: announcement.ingestedAt,
					});
				}
				break;
			}

			case "cancellation": {
				let matchedAny = false;
				for (const meal of candidates) {
					const idx = findMatchingDishIndex(meal.items, details.cancelledItem);
					if (idx !== -1) {
						meal.items.splice(idx, 1);
						matchedAny = true;
					}
				}
				if (!isUnslotted || matchedAny || candidates.length === 0) {
					mealChanges.push({
						id: announcement.id,
						mealDate: announcement.mealDate,
						mealSlot: announcement.mealSlot,
						targetVendor: announcement.vendor,
						changeType: "cancellation",
						affectedItem: details.cancelledItem,
						originalItem: null,
						sourceMessageId: announcement.messageId,
						ingestedAt: announcement.ingestedAt,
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
					id: announcement.id,
					mealDate: announcement.mealDate,
					mealSlot: announcement.mealSlot,
					targetVendor: announcement.vendor,
					changeType: "addition",
					affectedItem: details.addedItem,
					originalItem: null,
					sourceMessageId: announcement.messageId,
					ingestedAt: announcement.ingestedAt,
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

	const swaps = relevantAnnouncements.filter((a) => a.announcementType === "meal_swap");
	const dishUpdates = relevantAnnouncements.filter((a) => a.announcementType === "dish_update");
	const timingRows = relevantAnnouncements.filter(
		(a) => a.announcementType === "timing_adjustment",
	);

	const mealChanges: MessMealChange[] = [];

	// Phase A: Resolve meal swaps first so dish updates apply against post-swap menus
	applyMealSwapAnnouncements(swaps, input, workingMeals, mealChanges);

	// Phase B: Resolve dish updates over active working menus
	applyDishUpdateAnnouncements(dishUpdates, workingMeals, mealChanges);

	// Phase C: Project timing adjustments into formatted extensions
	const timingExtensions: MessMealTimingExtension[] = timingRows.map((row) => ({
		id: row.id,
		mealDate: row.mealDate,
		mealSlot: row.mealSlot ?? input.mealSlot ?? "lunch",
		targetVendor: row.vendor,
		extendedTimings: formatTimingAdjustment(row.details as TimingAdjustmentPayload),
		sourceMessageId: row.messageId,
		ingestedAt: row.ingestedAt,
	}));

	// Phase D: Chronologically merge location splits
	const locationDetail = mergeLocationSplits(relevantAnnouncements);

	const meals: MessMeal[] = workingMeals.map((meal) => ({
		id: meal.id,
		mealDate: meal.mealDate,
		mealSlot: meal.mealSlot,
		vendor: meal.vendor,
		items: meal.items,
		sourceMessageId: meal.sourceMessageId,
		ingestedAt: meal.ingestedAt,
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
