import fs from "fs";
import path from "path";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";

/**
 * Result returned upon successfully dispatching a direct WhatsApp message.
 */
export interface SendDirectResult {
	success: true;
	sentMessageId: string;
	sentTimestamp: string;
}

/**
 * Input options for broadcasting an announcement to the test WhatsApp group.
 */
export interface PostAnnouncementOptions {
	text?: string;
	mediaPath?: string;
}

/**
 * Result returned upon successfully broadcasting a group announcement.
 */
export interface PostAnnouncementResult {
	success: true;
	sentMessageId: string;
	sentTimestamp: string;
	targetGroupJid: string;
	hasMedia: boolean;
	mediaType?: string;
}

/**
 * Outbound transport delivering messages strictly to domain-locked bot or group targets.
 */
export class TestMessageSender {
	/**
	 * Creates a new TestMessageSender instance.
	 *
	 * @param socketManager Socket manager providing active Baileys socket.
	 * @param botJid Locked recipient JID for direct chat testing.
	 * @param testGroupJid Locked recipient group JID for announcement testing.
	 */
	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly botJid: string,
		private readonly testGroupJid: string,
	) {}

	/**
	 * Sends a plain-text direct message strictly to the configured Iny bot JID.
	 *
	 * @param message Text content of the direct message.
	 * @returns Confirmation envelope with sent message ID and ISO timestamp.
	 */
	public async sendDirectMessage(message: string): Promise<SendDirectResult> {
		const socket = this.socketManager.getSocket();
		const sent = await socket.sendMessage(this.botJid, { text: message });
		return {
			success: true,
			sentMessageId: sent?.key?.id || "",
			sentTimestamp: new Date().toISOString(),
		};
	}

	/**
	 * Broadcasts an operational text announcement or media attachment to the test group.
	 *
	 * @param options Announcement options containing text, mediaPath, or both.
	 * @returns Confirmation envelope with message ID, media metadata, and timestamp.
	 * @throws Error if neither text nor mediaPath is provided, or if test group is unconfigured.
	 */
	public async postGroupAnnouncement(
		options: PostAnnouncementOptions,
	): Promise<PostAnnouncementResult> {
		if (!options.text && !options.mediaPath) {
			throw new Error("INVALID_PAYLOAD: At least text or mediaPath must be provided");
		}
		if (!this.testGroupJid) {
			throw new Error("MISSING_CONFIG: INY_TEST_GROUP_JID is not configured");
		}

		const socket = this.socketManager.getSocket();
		const { payload, hasMedia, mediaType } = this.buildMediaPayload(options);
		const sent = await socket.sendMessage(this.testGroupJid, payload);

		return {
			success: true,
			sentMessageId: sent?.key?.id || "",
			sentTimestamp: new Date().toISOString(),
			targetGroupJid: this.testGroupJid,
			hasMedia,
			mediaType,
		};
	}

	/**
	 * Resolves media attachment files and constructs the appropriate Baileys message payload.
	 *
	 * @param options Announcement options with optional mediaPath and caption text.
	 * @returns Formatted Baileys message content with media classification.
	 */
	private buildMediaPayload(options: PostAnnouncementOptions): {
		payload: AnyMessageContent;
		hasMedia: boolean;
		mediaType?: string;
	} {
		if (!options.mediaPath) {
			return { payload: { text: options.text || "" }, hasMedia: false };
		}

		if (!fs.existsSync(options.mediaPath)) {
			throw new Error(`FILE_NOT_FOUND: Media file not found at ${options.mediaPath}`);
		}

		const buffer = fs.readFileSync(options.mediaPath);
		const ext = path.extname(options.mediaPath).toLowerCase();
		if (ext === ".pdf") {
			return {
				payload: {
					document: buffer,
					mimetype: "application/pdf",
					caption: options.text,
					fileName: path.basename(options.mediaPath),
				},
				hasMedia: true,
				mediaType: "application/pdf",
			};
		}

		const mediaType = ext === ".png" ? "image/png" : "image/jpeg";
		return {
			payload: { image: buffer, caption: options.text, mimetype: mediaType },
			hasMedia: true,
			mediaType,
		};
	}
}
