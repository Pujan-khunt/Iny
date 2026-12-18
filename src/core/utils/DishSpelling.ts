/**
 * Pure deterministic dish spelling, portion-unit, and Title Case normalizer.
 * Only repairs genuine typos observed across historical and current campus menus
 * without altering valid regional spelling variants.
 */

const SINGLE_WORD_TYPO_MAP: Readonly<Record<string, string>> = {
	balusal: "balushahi",
	balushah: "balushahi",
	bathura: "bhatura",
	betroot: "beetroot",
	bhoondi: "boondi",
	boild: "boiled",
	capati: "chapati",
	catpata: "chatpata",
	chetined: "chettinad",
	chilly: "chilli",
	coleslow: "coleslaw",
	corrinder: "coriander",
	corrionder: "coriander",
	frymes: "fryums",
	fryms: "fryums",
	gattha: "gatta",
	jalfrezy: "jalfrezi",
	jeerrice: "jeera rice",
	jelebi: "jalebi",
	kadi: "kadhi",
	keseri: "kesari",
	kolapuri: "kolhapuri",
	kopta: "kofta",
	lubai: "lobia",
	macroni: "macaroni",
	mendu: "medu",
	msala: "masala",
	pangal: "pongal",
	parata: "paratha",
	payaza: "pyaza",
	peast: "peas",
	puliyogere: "puliyogare",
	pullyogere: "puliyogare",
	sbji: "sabji",
	thadka: "tadka",
	vermicilli: "vermicelli",
	wthite: "white",
	yeloow: "yellow",
};

const PHRASE_TYPO_RULES: ReadonlyArray<readonly [RegExp, string]> = [
	[/\baloo parota\b/g, "aloo paratha"],
	[/\bdam aloo\b/g, "dum aloo"],
	[/\bfruits juice\b/g, "fruit juice"],
	[/\bfruits custard\b/g, "fruit custard"],
	[/\bkadhi paneer\b/g, "kadai paneer"],
	[/\bkara pongal\b/g, "khara pongal"],
	[/\bmiss pav\b/g, "misal pav"],
	[/\bsemi upma\b/g, "semiya upma"],
];

/**
 * Normalizes a dish label into consistent Title Case, collapsing extra whitespace,
 * fixing verified menu spelling/portion-unit typos, and preserving lowercase `'s` possessives.
 */
export function normalizeDishName(raw: string): string {
	let normalized = raw
		.trim()
		.replace(/\s+/g, " ")
		.replace(/\(\s+/g, "(")
		.replace(/\s+\)/g, ")")
		.replace(/([a-z0-9])\(/gi, "$1 (")
		.toLowerCase();

	normalized = normalized.replace(/\b[a-z]+\b/g, (word) => SINGLE_WORD_TYPO_MAP[word] ?? word);

	for (const [pattern, replacement] of PHRASE_TYPO_RULES) {
		normalized = normalized.replace(pattern, replacement);
	}

	normalized = normalized
		.replace(/\b(\d+)\s*(?:pcs?|ps|psc)\b/g, (_, qty: string) =>
			Number(qty) === 1 ? "1 pc" : `${qty} pcs`,
		)
		.replace(/\b(\d+)\s*serve\b/g, "$1 serve");

	return normalized.replace(
		/(^|[\s/(\-+&,])([a-z])/g,
		(_, sep: string, ch: string) => `${sep}${ch.toUpperCase()}`,
	);
}
