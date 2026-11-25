import { extractMessageContent, proto } from "@whiskeysockets/baileys";

/**
 * Extracts plain-text conversation, extended text, or media captions from a Baileys message stanza,
 * unwrapping ephemeral, view-once, and template message wrappers using Baileys extractMessageContent.
 *
 * @param msg Raw Baileys message info.
 * @returns Clean message text string, or null if no textual content is present.
 */
export function extractMessageText(msg: proto.IWebMessageInfo): string | null {
	if (!msg.message) return null;
	const m = extractMessageContent(msg.message);
	if (!m) return null;
	return (
		m.conversation ||
		m.extendedTextMessage?.text ||
		m.imageMessage?.caption ||
		m.documentMessage?.caption ||
		null
	);
}
