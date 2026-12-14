/**
 * Extracts normalized `WhatsAppContent` payloads from raw Baileys `WAMessage` stanzas,
 * formats bounded single-line log previews, and constructs retrying lazy media downloaders.
 */
import { downloadMediaMessage, normalizeMessageContent, WAMessage } from "@whiskeysockets/baileys";
import type { LoggerPort } from "../../../../core/ports/LoggerPort";
import type {
	WhatsAppContent,
	WhatsAppMediaContent,
	WhatsAppUnsupportedContent,
} from "./NormalizedWhatsAppMessage";

const MAX_PREVIEW_LENGTH = 500;
const TRUNCATION_SUFFIX = " ... [truncated]";
const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [100, 200];

type UnwrappedContent = NonNullable<ReturnType<typeof normalizeMessageContent>>;

function formatTextPreview(text: string): string {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (normalized.length <= MAX_PREVIEW_LENGTH) {
		return normalized;
	}
	return normalized.slice(0, MAX_PREVIEW_LENGTH) + TRUNCATION_SUFFIX;
}

function formatImagePreview(caption: string | null | undefined, mimeType: string): string {
	const formattedCaption = caption ? formatTextPreview(caption) : "";
	if (formattedCaption !== "") {
		return `${formattedCaption} (${mimeType})`;
	}
	return `[image without caption] (${mimeType})`;
}

function formatDocumentPreview(
	caption: string | null | undefined,
	fileName: string | null | undefined,
	mimeType: string,
): string {
	const trimmedName = fileName?.trim();
	const label = trimmedName ? `[document: ${trimmedName}]` : "[document]";
	const formattedCaption = caption ? formatTextPreview(caption) : "";
	if (formattedCaption !== "") {
		return `${label} ${formattedCaption} (${mimeType})`;
	}
	return `${label} (${mimeType})`;
}

function buildUnsupportedContent(rawMessage: WAMessage["message"]): WhatsAppUnsupportedContent {
	const rawKeys = rawMessage ? Object.keys(rawMessage) : [];
	const preview =
		rawKeys.length === 0 ? "[unsupported: empty]" : `[unsupported: ${rawKeys.join(", ")}]`;
	return { type: "unsupported", rawKeys, preview };
}

export class WhatsAppMessageContentExtractor {
	constructor(
		private readonly logger: LoggerPort,
		private readonly downloadMediaFn: typeof downloadMediaMessage = downloadMediaMessage,
		private readonly retryDelaysMs: readonly number[] = DEFAULT_RETRY_DELAYS_MS,
	) {}

	/** Unwraps and classifies a raw Baileys message into a `WhatsAppContent` variant. */
	extractContent(raw: WAMessage): WhatsAppContent {
		const unwrapped = raw.message ? normalizeMessageContent(raw.message) : undefined;
		if (unwrapped) {
			const media = this.resolveMedia(raw, unwrapped);
			if (media) return media;

			const text = unwrapped.conversation ?? unwrapped.extendedTextMessage?.text;
			if (text !== undefined && text !== null) {
				return {
					type: "text",
					text,
					preview: formatTextPreview(text),
				};
			}
		}

		return buildUnsupportedContent(raw.message);
	}

	private resolveMedia(raw: WAMessage, unwrapped: UnwrappedContent): WhatsAppMediaContent | null {
		if (unwrapped.imageMessage) {
			const mimeType = unwrapped.imageMessage.mimetype ?? "image/jpeg";
			const caption = unwrapped.imageMessage.caption ?? null;
			return {
				type: "image",
				text: caption,
				mimeType,
				preview: formatImagePreview(caption, mimeType),
				downloadMedia: () => this.downloadMedia(raw),
			};
		}

		if (unwrapped.documentMessage) {
			const doc = unwrapped.documentMessage;
			const mimeType = doc.mimetype ?? "application/pdf";
			const text = doc.caption ?? doc.fileName ?? null;
			return {
				type: "document",
				text,
				mimeType,
				preview: formatDocumentPreview(doc.caption, doc.fileName, mimeType),
				downloadMedia: () => this.downloadMedia(raw),
			};
		}

		return null;
	}

	private async downloadMedia(raw: WAMessage): Promise<Buffer | null> {
		let lastError: unknown;
		const totalAttempts = this.retryDelaysMs.length + 1;
		for (let attempt = 0; attempt < totalAttempts; attempt++) {
			try {
				const downloaded = await this.downloadMediaFn(raw, "buffer", {});
				return Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded);
			} catch (error) {
				lastError = error;
				await this.waitForRetry(attempt);
			}
		}

		this.logger.warn("Failed to download media for message", {
			error: lastError,
			messageId: raw.key.id,
			remoteJid: raw.key.remoteJid,
		});
		return null;
	}

	private async waitForRetry(attempt: number): Promise<void> {
		const delayMs = this.retryDelaysMs[attempt];
		if (delayMs !== undefined && delayMs > 0) {
			await new Promise((resolve) => setTimeout(resolve, delayMs));
		}
	}
}
