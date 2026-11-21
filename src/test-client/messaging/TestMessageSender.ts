import fs from "fs";
import path from "path";
import type { AnyMessageContent } from "@whiskeysockets/baileys";
import { TestClientSocketManager } from "../socket/TestClientSocketManager";

export interface SendDirectResult {
	success: true;
	sentMessageId: string;
	sentTimestamp: string;
}

export interface PostAnnouncementOptions {
	text?: string;
	mediaPath?: string;
}

export interface PostAnnouncementResult {
	success: true;
	sentMessageId: string;
	sentTimestamp: string;
	targetGroupJid: string;
	hasMedia: boolean;
	mediaType?: string;
}

export class TestMessageSender {
	constructor(
		private readonly socketManager: TestClientSocketManager,
		private readonly botJid: string,
		private readonly testGroupJid: string,
	) {}

	public async sendDirectMessage(message: string): Promise<SendDirectResult> {
		const socket = this.socketManager.getSocket();
		const sent = await socket.sendMessage(this.botJid, { text: message });
		return {
			success: true,
			sentMessageId: sent?.key?.id || "",
			sentTimestamp: new Date().toISOString(),
		};
	}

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
