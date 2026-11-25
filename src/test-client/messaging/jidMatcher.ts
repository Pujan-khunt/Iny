import { WhatsAppJid } from "../../adapters/common/whatsapp/WhatsAppJid";

function extractDetectedLid(remoteJid: string | null | undefined): string | undefined {
	if (!remoteJid || !WhatsAppJid.isLidUser(remoteJid)) return undefined;
	return WhatsAppJid.normalize(remoteJid) ?? undefined;
}

/**
 * Checks whether an incoming message sender matches the bot JID or bot LID.
 *
 * @param remoteJid The direct remote JID of the sender.
 * @param remoteJidAlt The alternate remote JID.
 * @param botJid The target bot phone JID.
 * @param botLid Known cached bot LID, if any.
 * @returns Match determination and newly discovered bot LID if detected.
 */
export function matchBotSender(
	remoteJid: string | null | undefined,
	remoteJidAlt: string | null | undefined,
	botJid: string,
	botLid: string | null,
): { matched: boolean; detectedLid?: string } {
	if (remoteJid && WhatsAppJid.isSameJid(remoteJid, botJid)) {
		return { matched: true };
	}
	if (remoteJidAlt && WhatsAppJid.isSameJid(remoteJidAlt, botJid)) {
		return { matched: true, detectedLid: extractDetectedLid(remoteJid) };
	}
	if (botLid && remoteJid && WhatsAppJid.isSameJid(remoteJid, botLid)) {
		return { matched: true };
	}
	return { matched: false };
}
