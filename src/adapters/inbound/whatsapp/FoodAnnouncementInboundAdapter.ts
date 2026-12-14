/**
 * Driving inbound adapter capturing official food announcement group messages,
 * downloading attached media lazily, and queueing jobs into `MessInboxPort`.
 * Invariant: Never sends outbound replies to the food announcement group.
 */
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { MessInboxPort, NewMessJob } from "../../../core/ports/MessInboxPort";
import { WhatsAppJid } from "../../common/whatsapp/WhatsAppJid";
import type {
	GroupWhatsAppMessage,
	NormalizedWhatsAppMessage,
	WhatsAppMessageHandler,
	WhatsAppUpsertType,
} from "./router/NormalizedWhatsAppMessage";

/** Configured group scope and required food capture collaborators. */
export interface FoodAnnouncementInboundAdapterOptions {
	readonly targetGroupJid: string;
	readonly inbox: MessInboxPort;
	readonly logger: LoggerPort;
}

function resolveFilterReason(message: GroupWhatsAppMessage): string | null {
	if (message.content.type === "unsupported") return "unsupported_content_type";
	if (message.content.type === "text" && message.content.text.trim().length === 0) {
		return "empty_text";
	}
	return null;
}

export class FoodAnnouncementInboundAdapter implements WhatsAppMessageHandler {
	readonly name = "food-announcement";
	readonly acceptedUpsertTypes: readonly WhatsAppUpsertType[] = ["notify", "append"];

	private readonly targetGroupJid: string;
	private readonly inbox: MessInboxPort;
	private readonly logger: LoggerPort;

	constructor(options: FoodAnnouncementInboundAdapterOptions) {
		this.targetGroupJid = options.targetGroupJid;
		this.inbox = options.inbox;
		this.logger = options.logger;
	}

	/** Accepts supported content exclusively from the configured group. */
	matches(message: NormalizedWhatsAppMessage): boolean {
		if (message.chatType !== "group") return false;
		if (!WhatsAppJid.isSameJid(message.chatJid, this.targetGroupJid)) return false;

		const reason = resolveFilterReason(message);
		if (reason) {
			this.logger.debug("Food announcement handler skipped target group message", {
				messageId: message.messageId,
				reason,
				contentPreview: message.content.preview,
				...(message.content.type === "unsupported" ? { rawKeys: message.content.rawKeys } : {}),
			});
			return false;
		}
		return true;
	}

	/** Downloads matched media lazily and enqueues job metadata into `MessInboxPort`. */
	async handle(message: NormalizedWhatsAppMessage): Promise<void> {
		if (!this.matches(message) || message.content.type === "unsupported") return;

		let phase: "download" | "capture" = "download";
		try {
			const sentAt = new Date(message.timestamp);
			let job: NewMessJob;

			if (message.content.type === "text") {
				phase = "capture";
				job = {
					messageId: message.messageId,
					senderJid: message.senderJid,
					sentAt,
					messageType: "text",
					textBody: message.content.text,
				};
			} else {
				const mediaBuffer = await message.content.downloadMedia();
				if (!mediaBuffer || mediaBuffer.byteLength === 0) {
					throw new Error("Food announcement media download returned no content");
				}
				this.logger.debug("Downloaded media attachment for food announcement", {
					messageId: message.messageId,
					mediaMimeType: message.content.mimeType,
					bufferSize: mediaBuffer.length,
				});
				phase = "capture";
				job = {
					messageId: message.messageId,
					senderJid: message.senderJid,
					sentAt,
					messageType: "media",
					textBody: message.content.text,
					mediaBuffer,
					mediaMimeType: message.content.mimeType,
				};
			}

			this.logger.info("Enqueuing new mess job", { messageId: message.messageId });
			await this.inbox.addJob(job);
		} catch (error) {
			this.logger.error("Food announcement handling failed", {
				error,
				messageId: message.messageId,
				phase,
			});
			throw error;
		}
	}
}
