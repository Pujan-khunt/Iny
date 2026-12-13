/**
 * Unit tests for pure dish normalization and 3-tier fuzzy dish matching.
 */
import { describe, expect, it } from "vitest";
import {
	findMatchingDishIndex,
	normalizeDishText,
} from "../../../../src/core/services/mess-overlay/DishMatcher";

describe("normalizeDishText", () => {
	it.each([
		{
			label: "lowercases and strips punctuation",
			input: "Steamed-Rice!",
			expected: "steamed rice",
		},
		{
			label: "strips parenthesized portion suffix",
			input: "Mendu Vada ( 2 PCS )",
			expected: "mendu vada",
		},
		{
			label: "strips hyphenated serving suffix",
			input: "Carrot Halwa- 1 serving",
			expected: "carrot halwa",
		},
		{
			label: "preserves original text when portion stripping empties the string",
			input: "2 Eggs",
			expected: "2 eggs",
		},
	])("$label -> $expected", ({ input, expected }) => {
		expect(normalizeDishText(input)).toBe(expected);
	});
});

describe("findMatchingDishIndex", () => {
	const menu = ["Steamed Rice", "Dal Fry", "Paneer Butter Masala", "Masala Dosa"];

	it.each([
		{ label: "exact case-insensitive match", target: "dal fry", expected: 1 },
		{ label: "punctuation-normalized match", target: "Steamed-Rice!", expected: 0 },
		{ label: "substring >= 4 chars", target: "Dosa", expected: 3 },
		{ label: "reordered tokens >= 0.65 Jaccard", target: "Butter Paneer Masala", expected: 2 },
		{ label: "rejects short < 4 char substring false positive", target: "fry", expected: -1 },
		{ label: "rejects unrelated dish", target: "Gulab Jamun", expected: -1 },
		{ label: "returns -1 for empty or punctuation-only target", target: " --- ", expected: -1 },
	])("$label -> index $expected", ({ target, expected }) => {
		expect(findMatchingDishIndex(menu, target)).toBe(expected);
	});

	it.each([
		{
			label: "Hindi transliteration drift (Gobhi vs Gobi)",
			items: ["Aloo Gobi Capsicum", "Dal Tadka"],
			target: "Aloo Gobhi Capsicum",
			expected: 0,
		},
		{
			label: "aspiration/spelling variant (Bhature vs Bathura)",
			items: ["Chole Bathura", "Pickle"],
			target: "Chole Bhature",
			expected: 0,
		},
		{
			label: "token reorder + mutter/matar canonicalization",
			items: ["Malai Methi Mutter", "Roti"],
			target: "Methi Malai Matar",
			expected: 0,
		},
		{
			label: "portion suffix stripped (2 Ps)",
			items: ["Mendu Vada 2 Ps", "Sambar"],
			target: "Medu Vada",
			expected: 0,
		},
		{
			label: "parenthesized portion suffix stripped (( 2 PCS ))",
			items: ["Mendu Vada ( 2 PCS )", "Chutney"],
			target: "Medu Vada",
			expected: 0,
		},
		{
			label: "aspiration variant (Chapati vs Chapathi)",
			items: ["Chapathi", "Rice"],
			target: "Chapati",
			expected: 0,
		},
		{
			label: "portion suffix stripped (- 1 serving)",
			items: ["Carrot Halwa- 1 serving", "Milk"],
			target: "Carrot Halwa",
			expected: 0,
		},
		{
			label: "single-char OCR/typo on len >= 5 token (Loriya vs Lobiya)",
			items: ["Loriya Masala", "Jeera Rice"],
			target: "Lobiya Masala",
			expected: 0,
		},
		{
			label: "portion-only dish label matches itself via non-empty fallback",
			items: ["2 Eggs", "Bread"],
			target: "2 Eggs",
			expected: 0,
		},
		{
			label: "Tier 2 picks smallest length delta among substring candidates",
			items: ["Plain Masala Dosa Special", "Masala Dosa"],
			target: "Dosa",
			expected: 1,
		},
		{
			label: "skips empty/punctuation-only menu items cleanly during token overlap",
			items: ["---", "Dal Tadka"],
			target: "Tadka Dal!",
			expected: 1,
		},
		{
			label: "rejects partial token overlap below 0.65 Jaccard",
			items: ["Aloo Matar", "Roti"],
			target: "Paneer Matar",
			expected: -1,
		},
		{
			label: "rejects fuzzy edit when token length delta > 1",
			items: ["Masala Lobiya", "Rice"],
			target: "Lobiyasaur Masala",
			expected: -1,
		},
		{
			label: "false-positive guard: 4-char Curd does not match Veg Curry",
			items: ["Veg Curry", "Steamed Rice"],
			target: "Curd",
			expected: -1,
		},
	])("$label -> index $expected", ({ items, target, expected }) => {
		expect(findMatchingDishIndex(items, target)).toBe(expected);
	});
});
