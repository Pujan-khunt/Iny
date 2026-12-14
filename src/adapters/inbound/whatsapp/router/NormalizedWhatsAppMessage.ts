/**
 * Transport-level normalized WhatsApp message contract and handler interface.
 * Isolates inbound routing and driving adapters from raw Baileys protobuf stanzas
 * using discriminated unions for content payloads and chat container variants.
 */
import type { WAMessage } from "@whiskeysockets/baileys";

export type WhatsAppChatType = "direct" | "group" | "broadcast";

export type WhatsAppSenderType = "pn" | "lid" | "unknown";

export type WhatsAppUpsertType = "notify" | "append";

interface BaseWhatsAppContent {
	readonly preview: string;
}

export interface WhatsAppTextContent extends BaseWhatsAppContent {
	readonly type: "text";
	readonly text: string;
}

export interface WhatsAppMediaContent extends BaseWhatsAppContent {
	readonly type: "image" | "document";
	readonly text: string | null;
	readonly mimeType: string;
	readonly downloadMedia: () => Promise<Buffer | null>;
}

export interface WhatsAppUnsupportedContent extends BaseWhatsAppContent {
	readonly type: "unsupported";
	readonly rawKeys: readonly string[];
}

export type WhatsAppContent =
	WhatsAppTextContent | WhatsAppMediaContent | WhatsAppUnsupportedContent;

/** Ingestion payload representing a raw Baileys `messages.upsert` event batch. */
export interface WhatsAppUpsertPayload {
	readonly type: WhatsAppUpsertType;
	readonly messages: readonly WAMessage[];
}

interface BaseNormalizedWhatsAppMessage {
	/** Unique stanza message identifier (e.g. wamid or Baileys ID). */
	readonly messageId: string;
	/** Canonical conversation container JID (`@s.whatsapp.net`, `@lid`, `@g.us`, or `@broadcast`). */
	readonly chatJid: string;
	/** Canonical author JID (individual participant in groups; remote user in direct chats). */
	readonly senderJid: string;
	/** Sender identity format classification. */
	readonly senderType: WhatsAppSenderType;
	/** Sender WhatsApp profile display name (`raw.pushName`), or `null` if absent. */
	readonly pushName: string | null;
	/** True if the message was authored by the connected bot identity. */
	readonly fromMe: boolean;
	/** Actual transport delivery mode, retained independently of handler routing. */
	readonly upsertType: WhatsAppUpsertType;
	/** Message creation epoch milliseconds, falling back to current time when missing/invalid. */
	readonly timestamp: number;
	/** Extracted content payload metadata and lazy media downloader for media variants. */
	readonly content: WhatsAppContent;
}

export interface DirectWhatsAppMessage extends BaseNormalizedWhatsAppMessage {
	readonly chatType: "direct";
	/** Companion LID JID when `remoteJidAlt` provides a PN/LID pairing, or `null`. */
	readonly companionLidJid: string | null;
}

export interface GroupWhatsAppMessage extends BaseNormalizedWhatsAppMessage {
	readonly chatType: "group";
}

export interface BroadcastWhatsAppMessage extends BaseNormalizedWhatsAppMessage {
	readonly chatType: "broadcast";
}

export type NormalizedWhatsAppMessage =
	DirectWhatsAppMessage | GroupWhatsAppMessage | BroadcastWhatsAppMessage;

/** Routes matching normalized messages through the handler's declared delivery modes. */
export interface WhatsAppMessageHandler {
	readonly name: string;
	/** Accepted Baileys upsert delivery modes (`"notify"` for live, `"append"` for history replay). */
	readonly acceptedUpsertTypes: readonly WhatsAppUpsertType[];
	matches(message: NormalizedWhatsAppMessage): boolean;
	handle(message: NormalizedWhatsAppMessage): Promise<void>;
}
