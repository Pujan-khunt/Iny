/**
 * Domain-locked outbound WhatsApp transport for the test client.
 * Sends direct messages strictly to `botJid` and group announcements/media strictly to `testGroupJid`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";

const SUPPORTED_IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".webp": "image/webp",
};

export interface SendDirectResult {
	readonly success: true;
	readonly sentMessageId: string;
	readonly sentTimestamp: string;
}

export interface PostAnnouncementOptions {
	readonly text?: string;
	readonly mediaPath?: string;
}

export interface PostAnnouncementResult {
	readonly success: true;
	readonly sentMessageId: string;
	readonly sentTimestamp: string;
	readonly targetGroupJid: string;
	readonly hasMedia: boolean;
	readonly mediaType?: string;
}

async function readMediaFile(mediaPath: string): Promise<Buffer> {
	try {
		return await fs.readFile(mediaPath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			throw new Error(`FILE_NOT_FOUND: Media file not found at ${mediaPath}`);
		}
		throw err;
	}
}

/** Dispatches domain-locked direct messages and group announcements over `TestClientSocketManager`. */
export class TestMessageSender {
	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly botJid: string,
		private readonly testGroupJid: string | null,
	) {}

	/** Sends a plain-text direct message strictly to the configured Iny bot JID. */
	public async sendDirectMessage(message: string): Promise<SendDirectResult> {
		const socket = this.socketManager.getSocket();
		const sent = await socket.sendMessage(this.botJid, { text: message });
		return {
			success: true,
			sentMessageId: sent?.key?.id ?? "",
			sentTimestamp: new Date().toISOString(),
		};
	}

	/** Broadcasts a text announcement or supported media attachment (`.pdf`, `.jpg`, `.jpeg`, `.png`, `.webp`) to `testGroupJid`. */
	public async postGroupAnnouncement(
		options: PostAnnouncementOptions,
	): Promise<PostAnnouncementResult> {
		const hasText = Boolean(options.text && options.text.trim().length > 0);
		const trimmedMediaPath = options.mediaPath?.trim();
		if (!hasText && !trimmedMediaPath) {
			throw new Error("INVALID_PAYLOAD: At least text or mediaPath must be provided");
		}
		if (!this.testGroupJid) {
			throw new Error("MISSING_CONFIG: INY_TEST_GROUP_JID is not configured");
		}

		const socket = this.socketManager.getSocket();
		const { payload, hasMedia, mediaType } = await this.buildMediaPayload(
			hasText ? options.text : undefined,
			trimmedMediaPath,
		);
		const sent = await socket.sendMessage(this.testGroupJid, payload);

		return {
			success: true,
			sentMessageId: sent?.key?.id ?? "",
			sentTimestamp: new Date().toISOString(),
			targetGroupJid: this.testGroupJid,
			hasMedia,
			mediaType,
		};
	}

	private async buildMediaPayload(
		caption: string | undefined,
		mediaPath: string | undefined,
	): Promise<{ payload: AnyMessageContent; hasMedia: boolean; mediaType?: string }> {
		if (!mediaPath) {
			return { payload: { text: caption ?? "" }, hasMedia: false };
		}

		const ext = path.extname(mediaPath).toLowerCase();
		if (ext === ".pdf") {
			const buffer = await readMediaFile(mediaPath);
			return {
				payload: {
					document: buffer,
					mimetype: "application/pdf",
					caption,
					fileName: path.basename(mediaPath),
				},
				hasMedia: true,
				mediaType: "application/pdf",
			};
		}

		const imageMimeType = SUPPORTED_IMAGE_MIME_TYPES[ext];
		if (!imageMimeType) {
			throw new Error(
				`INVALID_MEDIA_TYPE: Unsupported media extension "${ext || "(none)"}". Supported types: .pdf, .jpg, .jpeg, .png, .webp`,
			);
		}

		const buffer = await readMediaFile(mediaPath);
		return {
			payload: { image: buffer, caption, mimetype: imageMimeType },
			hasMedia: true,
			mediaType: imageMimeType,
		};
	}
}
