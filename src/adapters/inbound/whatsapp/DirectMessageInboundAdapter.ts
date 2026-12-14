/**
 * Driving WhatsApp inbound adapter for direct 1-on-1 text messages.
 * Resolves the sender's canonical Linked Identity (LID), enrolls them on first contact,
 * and hands off a domain `UserMessage` to `HandleIncomingUserMessage`.
 */
import type { UserMessage } from "../../../core/entities/Message";
import type { LoggerPort } from "../../../core/ports/LoggerPort";
import type { UserIdentityPort } from "../../../core/ports/UserIdentityPort";
import type { HandleIncomingUserMessage } from "../../../core/use-cases/HandleIncomingUserMessage";
import { WhatsAppJid } from "../../common/whatsapp/WhatsAppJid";
import type {
	DirectWhatsAppMessage,
	NormalizedWhatsAppMessage,
	WhatsAppMessageHandler,
	WhatsAppTextContent,
	WhatsAppUpsertType,
} from "./router/NormalizedWhatsAppMessage";

function isDirectTextMessage(
	message: NormalizedWhatsAppMessage,
): message is DirectWhatsAppMessage & { readonly content: WhatsAppTextContent } {
	return (
		message.chatType === "direct" &&
		message.content.type === "text" &&
		message.content.text.trim().length > 0
	);
}

export class DirectMessageInboundAdapter implements WhatsAppMessageHandler {
	readonly name = "direct-message";
	readonly acceptedUpsertTypes: readonly WhatsAppUpsertType[] = ["notify"];

	constructor(
		private readonly useCase: HandleIncomingUserMessage,
		private readonly userIdentity: UserIdentityPort,
		private readonly resolveLidForPn: (pnJid: string) => Promise<string | null>,
		private readonly logger: LoggerPort,
	) {}

	matches(message: NormalizedWhatsAppMessage): boolean {
		return isDirectTextMessage(message);
	}

	async handle(message: NormalizedWhatsAppMessage): Promise<void> {
		if (!isDirectTextMessage(message)) return;

		const lidJid = await this.resolveCanonicalLidJid(message);
		if (!lidJid) {
			this.logger.warn("Direct message ignored: unable to resolve sender LID", {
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
			name: message.pushName,
		});

		const userMessage: UserMessage = {
			id: message.messageId,
			userId,
			replyTo: message.chatJid,
			role: "user",
			content: message.content.text,
			timestamp: new Date(message.timestamp),
		};

		await this.useCase.execute(userMessage);
	}

	private async resolveCanonicalLidJid(message: DirectWhatsAppMessage): Promise<string | null> {
		if (message.senderType === "lid") {
			return message.senderJid;
		}
		if (message.senderType !== "pn") {
			return null;
		}
		if (message.companionLidJid) {
			return message.companionLidJid;
		}
		const resolved = await this.resolveLidForPn(message.senderJid);
		if (!resolved) {
			return null;
		}
		const normalized = WhatsAppJid.normalize(resolved);
		return normalized && WhatsAppJid.isLidUser(normalized) ? normalized : null;
	}
}
