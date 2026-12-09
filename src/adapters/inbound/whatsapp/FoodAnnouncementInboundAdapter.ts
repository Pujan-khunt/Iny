/**
 * Driving inbound adapter capturing official food announcement group messages,
 * downloading attached media lazily, and queueing jobs via HandleInboundMessNotice.
 * Invariant: Never sends outbound replies to the food announcement group.
 */
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { NewMessJob } from "../../../core/ports/MessInboxPort";
import type { HandleInboundMessNotice } from "../../../core/use-cases/HandleInboundMessNotice";
import {
	NormalizedWhatsAppMessage,
	WhatsAppMessageHandler,
	WhatsAppUpsertType,
} from "./router/NormalizedWhatsAppMessage";

/** Configured group scope and required food capture collaborators. */
export interface FoodAnnouncementInboundAdapterOptions {
	readonly targetGroupJid: string;
	readonly useCase: HandleInboundMessNotice;
	readonly logger: LoggerPort;
}

export class FoodAnnouncementInboundAdapter implements WhatsAppMessageHandler {
	readonly name = "food-announcement";
	readonly acceptedUpsertTypes: readonly WhatsAppUpsertType[] = ["notify", "append"] as const;

	private readonly targetGroupJid: string;
	private readonly useCase: HandleInboundMessNotice;
	private readonly logger: LoggerPort;

	/** Receives configured group scope, inbound queueing use case, and logger. */
	constructor(options: FoodAnnouncementInboundAdapterOptions) {
		this.targetGroupJid = options.targetGroupJid;
		this.useCase = options.useCase;
		this.logger = options.logger;
	}

	/** Accepts supported content exclusively from the configured group. */
	matches(message: NormalizedWhatsAppMessage): boolean {
		if (message.chatJid !== this.targetGroupJid) return false;
		if (message.chatType !== "group") return false;

		const reason = this.resolveFilterReason(message);
		if (reason) {
			const rawKeys = message.content.type === "unsupported" ? message.content.rawKeys : undefined;
			this.logger.debug("Food announcement handler skipped target group message", {
				messageId: message.messageId,
				reason,
				contentPreview: message.content.preview,
				rawKeys,
			});
			return false;
		}
		return true;
	}

	private resolveFilterReason(message: NormalizedWhatsAppMessage): string | null {
		if (message.content.type === "unsupported") return "unsupported_content_type";
		if (message.content.type === "text") {
			if (!message.content.text || message.content.text.trim().length === 0) return "empty_text";
		}
		return null;
	}

	/** Downloads matched media lazily and enqueues job metadata into mess_inbox. */
	async handle(message: NormalizedWhatsAppMessage): Promise<void> {
		if (!this.matches(message)) return;
		let phase = "download";
		try {
			const mediaBytes = message.content.type === "text" ? null : await message.downloadMedia();
			if (message.content.type !== "text" && !mediaBytes?.byteLength) {
				throw new Error("Food announcement media download returned no content");
			}
			if (mediaBytes) {
				this.logger.debug("Downloaded media attachment for food announcement", {
					messageId: message.messageId,
					mediaMimeType: message.content.mimeType,
					bufferSize: mediaBytes.length,
				});
			}
			phase = "capture";
			await this.useCase.onNewMessage(this.buildEnqueueParams(message, mediaBytes));
		} catch (error) {
			this.logger.error("Food announcement handling failed", {
				error,
				messageId: message.messageId,
				phase,
			});
			throw error;
		}
	}

	private buildEnqueueParams(
		message: NormalizedWhatsAppMessage,
		mediaBytes: Uint8Array | null,
	): NewMessJob {
		const sentAt = new Date(message.originalTimestamp ?? message.timestamp);
		if (message.content.type === "text") {
			return {
				messageId: message.messageId,
				senderJid: message.senderJid,
				sentAt,
				messageType: "text",
				textBody: message.content.text ?? "",
			};
		}
		if (!mediaBytes) {
			throw new Error("Food announcement media download returned no content");
		}
		const mediaBuffer = Buffer.isBuffer(mediaBytes) ? mediaBytes : Buffer.from(mediaBytes);
		return {
			messageId: message.messageId,
			senderJid: message.senderJid,
			sentAt,
			messageType: "media",
			textBody: message.content.text,
			mediaBuffer,
			mediaMimeType: message.content.mimeType ?? "application/octet-stream",
		};
	}
}
