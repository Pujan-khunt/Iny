/**
 * Driving WhatsApp inbound adapter for direct 1-on-1 text messages.
 * Resolves the sender's canonical Linked Identity (LID), enrolls them on first contact,
 * and hands off a domain `UserMessage` to `HandleIncomingUserMessage`.
 */

import type { UserMessage } from "../../../core/entities/Message";
import { LoggerPort } from "../../../core/ports/LoggerPort";
import { UserIdentityPort } from "../../../core/ports/UserIdentityPort";
import { HandleIncomingUserMessage } from "../../../core/use-cases/HandleIncomingUserMessage";
import { WhatsAppJid } from "../../common/whatsapp/WhatsAppJid";
import {
	NormalizedWhatsAppMessage,
	WhatsAppMessageHandler,
	WhatsAppUpsertType,
} from "./router/NormalizedWhatsAppMessage";

export class DirectMessageInboundAdapter implements WhatsAppMessageHandler {
	readonly name = "direct-message";
	readonly acceptedUpsertTypes: readonly WhatsAppUpsertType[] = ["notify"] as const;

	constructor(
		private readonly useCase: HandleIncomingUserMessage,
		private readonly userIdentity: UserIdentityPort,
		private readonly resolveLidForPn: (pnJid: string) => Promise<string | null>,
		private readonly logger: LoggerPort,
	) {}

	matches(message: NormalizedWhatsAppMessage): boolean {
		return Boolean(
			message.chatType === "direct" &&
			message.content.type === "text" &&
			message.content.text &&
			message.content.text.trim().length > 0,
		);
	}

	async handle(message: NormalizedWhatsAppMessage): Promise<void> {
		const lidJid = await this.resolveCanonicalLidJid(message);
		if (!lidJid) {
			this.logger.warn("Direct message ignored: unable to resolve sender LID", undefined, {
				messageId: message.messageId,
				senderJid: message.senderJid,
			});
			return;
		}

		const phoneNumber =
			message.senderType === "pn" ? WhatsAppJid.toPhoneNumber(message.senderJid) : null;
		const userId = await this.userIdentity.findOrCreateUser({
			lidJid,
			phoneNumber,
			name: message.pushName ?? null,
		});

		const userMessage: UserMessage = {
			id: message.messageId,
			userId,
			replyTo: WhatsAppJid.normalize(message.chatJid) ?? message.chatJid,
			role: "user",
			content: message.content.text ?? "",
			timestamp: new Date(message.timestamp),
		};

		await this.useCase.execute(userMessage);
	}

	private async resolveCanonicalLidJid(message: NormalizedWhatsAppMessage): Promise<string | null> {
		if (message.senderType === "lid") {
			return WhatsAppJid.normalize(message.senderJid);
		}
		if (message.companionLidJid) {
			return WhatsAppJid.normalize(message.companionLidJid);
		}
		const resolved = await this.resolveLidForPn(message.senderJid);
		if (!resolved) {
			return null;
		}
		const normalized = WhatsAppJid.normalize(resolved);
		return normalized && WhatsAppJid.isLidUser(normalized) ? normalized : null;
	}
}
