/**
 * Pure dish text normalization and 3-tier fuzzy dish matching for mess overlays.
 * Bridges noisy PDF/OCR base menu labels and free-form announcement dish names.
 */

const MIN_SUBSTRING_MATCH_LENGTH = 4;
const MIN_TOKEN_OVERLAP_SCORE = 0.65;
const MIN_FUZZY_TOKEN_LENGTH = 5;
const MAX_TOKEN_EDIT_DISTANCE = 1;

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
	// Keep the original label when stripping leaves nothing (e.g. a dish named "2 Eggs").
	return stripped.length > 0 ? stripped : text;
}

/** Normalizes a dish label by stripping portion annotations, punctuation, and case. */
export function normalizeDishText(text: string): string {
	return stripPortionAnnotations(text)
		.toLowerCase()
		.replace(/[^a-z0-9\s]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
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

function extractCanonicalTokens(normalized: string): string[] {
	const tokens = new Set<string>();
	for (const part of normalized.split(" ")) {
		if (part.length > 0) {
			tokens.add(canonicalizeDishToken(part));
		}
	}
	return [...tokens];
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

function areDistinctTokensFuzzyMatch(a: string, b: string): boolean {
	// Short 4-char canonical tokens (e.g. "curd" vs "cury") false-match at edit distance 1.
	if (Math.min(a.length, b.length) < MIN_FUZZY_TOKEN_LENGTH) {
		return false;
	}
	if (Math.abs(a.length - b.length) > MAX_TOKEN_EDIT_DISTANCE) {
		return false;
	}
	return levenshteinDistance(a, b) <= MAX_TOKEN_EDIT_DISTANCE;
}

function computeFuzzyJaccardOverlap(canonA: readonly string[], canonB: readonly string[]): number {
	const matchedA = new Set<number>();
	const usedB = new Set<number>();
	let intersection = 0;

	// Claim all exact canonical matches first so fuzzy matching cannot steal an exact partner.
	for (let i = 0; i < canonA.length; i++) {
		const exactIdx = canonB.findIndex((tok, j) => !usedB.has(j) && tok === canonA[i]);
		if (exactIdx !== -1) {
			matchedA.add(i);
			usedB.add(exactIdx);
			intersection += 1;
		}
	}

	for (let i = 0; i < canonA.length; i++) {
		if (matchedA.has(i)) {
			continue;
		}
		const fuzzyIdx = canonB.findIndex(
			(tok, j) => !usedB.has(j) && areDistinctTokensFuzzyMatch(canonA[i], tok),
		);
		if (fuzzyIdx !== -1) {
			usedB.add(fuzzyIdx);
			intersection += 1;
		}
	}

	const union = canonA.length + canonB.length - intersection;
	return intersection / union;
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

	const targetTokens = extractCanonicalTokens(targetNorm);
	let bestOverlapIdx = -1;
	let bestOverlapScore = 0;
	for (let i = 0; i < normalizedItems.length; i++) {
		const itemNorm = normalizedItems[i];
		if (itemNorm.length === 0) {
			continue;
		}
		const score = computeFuzzyJaccardOverlap(extractCanonicalTokens(itemNorm), targetTokens);
		if (score >= MIN_TOKEN_OVERLAP_SCORE && score > bestOverlapScore) {
			bestOverlapScore = score;
			bestOverlapIdx = i;
		}
	}

	return bestOverlapIdx;
}
