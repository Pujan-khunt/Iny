/**
 * Stateless utility for normalizing, classifying, and comparing WhatsApp JIDs.
 * Wraps `@whiskeysockets/baileys` JID helpers with input trimming, lowercasing,
 * raw phone E.164 normalization, and PNJID (`@s.whatsapp.net`) / LIDJID (`@lid`) handling.
 * Does not parse message stanzas or resolve LID-to-PN mappings.
 */
import {
	jidNormalizedUser,
	isPnUser,
	isLidUser,
	isJidGroup,
	isJidBroadcast,
	S_WHATSAPP_NET,
} from "@whiskeysockets/baileys";

const MIN_E164_DIGITS = 7;
const MAX_E164_DIGITS = 15;

/**
 * Strips whitespace, lowercases, and normalizes an `@`-containing JID stanza.
 * Returns `""` when no `@` is present or the user segment before `@` is empty
 * (Baileys' `jidNormalizedUser("@s.whatsapp.net")` otherwise passes empty users through).
 */
function normalizeStanza(raw: string): string {
	const trimmed = raw.trim().toLowerCase();
	if (!trimmed.includes("@")) {
		return "";
	}
	const normalized = jidNormalizedUser(trimmed);
	return normalized.indexOf("@") > 0 ? normalized : "";
}

function canonicalizeForCompare(raw: string): string | null {
	const userJid = WhatsAppJid.normalize(raw);
	if (userJid !== null) {
		return userJid;
	}
	const stanza = normalizeStanza(raw);
	return stanza !== "" ? stanza : null;
}

export class WhatsAppJid {
	/**
	 * Normalizes an individual-user identifier into canonical `<user>@s.whatsapp.net` or `<id>@lid`.
	 * Strips device suffixes, converts `@c.us` to `@s.whatsapp.net`, validates 7–15 digits for raw
	 * phone inputs, and returns `null` for empty, invalid, or non-user (group/broadcast) JIDs.
	 */
	static normalize(raw: string): string | null {
		const trimmed = raw.trim().toLowerCase();
		if (trimmed === "") {
			return null;
		}

		if (trimmed.includes("@")) {
			const normalized = normalizeStanza(trimmed);
			if (normalized !== "" && (isPnUser(normalized) || isLidUser(normalized))) {
				return normalized;
			}
			return null;
		}

		const digitsOnly = trimmed.replace(/\D/g, "");
		if (digitsOnly.length < MIN_E164_DIGITS || digitsOnly.length > MAX_E164_DIGITS) {
			return null;
		}
		return `${digitsOnly}${S_WHATSAPP_NET}`;
	}

	/** Returns `true` if `jid` is a phone-number user (`@s.whatsapp.net` or legacy `@c.us`). */
	static isPnUser(jid: string): boolean {
		const normalized = normalizeStanza(jid);
		return normalized !== "" && Boolean(isPnUser(normalized));
	}

	/** Returns `true` if `jid` is a linked-identity user (`@lid`). */
	static isLidUser(jid: string): boolean {
		const normalized = normalizeStanza(jid);
		return normalized !== "" && Boolean(isLidUser(normalized));
	}

	/** Returns `true` if `jid` is a WhatsApp group chat (`@g.us`). */
	static isGroup(jid: string): boolean {
		const normalized = normalizeStanza(jid);
		return normalized !== "" && Boolean(isJidGroup(normalized));
	}

	/** Returns `true` if `jid` is a WhatsApp broadcast channel (`@broadcast`). */
	static isBroadcast(jid: string): boolean {
		const normalized = normalizeStanza(jid);
		return normalized !== "" && Boolean(isJidBroadcast(normalized));
	}

	/**
	 * Extracts phone digits from a PNJID or raw phone string.
	 * Returns `null` for LIDJIDs, non-user JIDs, or invalid inputs.
	 */
	static toPhoneNumber(rawOrJid: string): string | null {
		const normalized = this.normalize(rawOrJid);
		if (normalized === null || !normalized.endsWith(S_WHATSAPP_NET)) {
			return null;
		}
		return normalized.slice(0, -S_WHATSAPP_NET.length);
	}

	/**
	 * Compares two WhatsApp JIDs after canonical normalization (ignoring case, whitespace,
	 * and multi-device suffixes). Does not use Baileys' `areJidsSameUser`, which ignores
	 * the domain suffix and can collide across `@s.whatsapp.net` and `@lid`.
	 */
	static isSameJid(jid1: string, jid2: string): boolean {
		const canonical1 = canonicalizeForCompare(jid1);
		const canonical2 = canonicalizeForCompare(jid2);
		return canonical1 !== null && canonical1 === canonical2;
	}
}
