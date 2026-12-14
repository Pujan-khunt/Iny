/**
 * Normalizes raw Baileys `WAMessage` stanzas into canonical `NormalizedWhatsAppMessage` envelopes.
 * Validates stanza keys, canonicalizes JIDs, classifies chat/sender types, resolves timestamps,
 * and delegates payload extraction to `WhatsAppMessageContentExtractor`.
 */
import { toNumber, WAMessage } from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../../core/ports/LoggerPort";
import { WhatsAppJid } from "../../../common/whatsapp/WhatsAppJid";
import type {
	NormalizedWhatsAppMessage,
	WhatsAppChatType,
	WhatsAppSenderType,
	WhatsAppUpsertType,
} from "./NormalizedWhatsAppMessage";
import { WhatsAppMessageContentExtractor } from "./WhatsAppMessageContentExtractor";

// ECMAScript Date supports ±8.64e15 ms from epoch.
const MAX_DATE_MS = 8_640_000_000_000_000;

function normalizeJid(raw: string): string {
	return WhatsAppJid.normalize(raw) ?? raw.trim().toLowerCase();
}

function classifySenderType(jid: string): WhatsAppSenderType {
	if (WhatsAppJid.isLidUser(jid)) return "lid";
	if (WhatsAppJid.isPnUser(jid)) return "pn";
	return "unknown";
}

function resolveChatType(chatJid: string): WhatsAppChatType {
	if (WhatsAppJid.isGroup(chatJid)) return "group";
	return WhatsAppJid.isBroadcast(chatJid) ? "broadcast" : "direct";
}

function resolveTimestamp(rawTimestamp: WAMessage["messageTimestamp"]): number {
	const seconds = toNumber(rawTimestamp);
	const milliseconds = seconds * 1000;
	if (Number.isFinite(seconds) && seconds > 0 && milliseconds <= MAX_DATE_MS) {
		return milliseconds;
	}
	return Date.now();
}

function resolveDirectIdentity(
	raw: WAMessage,
	chatJid: string,
): {
	readonly senderJid: string;
	readonly senderType: WhatsAppSenderType;
	readonly companionLidJid: string | null;
} {
	const rawAlt = raw.key.remoteJidAlt?.trim();
	if (rawAlt) {
		const altJid = normalizeJid(rawAlt);
		if (WhatsAppJid.isLidUser(chatJid) && WhatsAppJid.isPnUser(altJid)) {
			return { senderJid: altJid, senderType: "pn", companionLidJid: chatJid };
		}
		if (WhatsAppJid.isPnUser(chatJid) && WhatsAppJid.isLidUser(altJid)) {
			return { senderJid: chatJid, senderType: "pn", companionLidJid: altJid };
		}
	}

	return {
		senderJid: chatJid,
		senderType: classifySenderType(chatJid),
		companionLidJid: null,
	};
}

export class WhatsAppMessageNormalizer {
	constructor(
		private readonly logger: LoggerPort,
		private readonly contentExtractor: WhatsAppMessageContentExtractor,
	) {}

	/** Normalizes a raw Baileys message into a canonical `NormalizedWhatsAppMessage`, or `null` if malformed. */
	normalize(raw: WAMessage, upsertType: WhatsAppUpsertType): NormalizedWhatsAppMessage | null {
		if (!raw?.key?.id?.trim() || !raw.key.remoteJid?.trim()) {
			this.logger.debug("Ignored malformed raw message missing key or id", {
				messageId: raw?.key?.id,
				reason: "missing_key_or_id",
			});
			return null;
		}

		const chatJid = normalizeJid(raw.key.remoteJid);
		const chatType = resolveChatType(chatJid);
		const content = this.contentExtractor.extractContent(raw);
		const timestamp = resolveTimestamp(raw.messageTimestamp);
		const common = {
			messageId: raw.key.id,
			chatJid,
			pushName: raw.pushName ?? null,
			fromMe: Boolean(raw.key.fromMe),
			upsertType,
			timestamp,
			content,
		};

		let normalized: NormalizedWhatsAppMessage;
		if (chatType === "direct") {
			const identity = resolveDirectIdentity(raw, chatJid);
			normalized = { ...common, chatType: "direct", ...identity };
		} else {
			const rawParticipant = raw.key.participant?.trim() || raw.participant?.trim();
			const senderJid = rawParticipant ? normalizeJid(rawParticipant) : chatJid;
			normalized = {
				...common,
				chatType,
				senderJid,
				senderType: classifySenderType(senderJid),
			};
		}

		this.logger.debug("Normalized incoming WhatsApp message", {
			messageId: normalized.messageId,
			chatJid: normalized.chatJid,
			chatType: normalized.chatType,
			contentType: normalized.content.type,
			senderJid: normalized.senderJid,
			contentPreview: normalized.content.preview,
		});
		return normalized;
	}
}
