/**
 * Loads recent conversational context messages for a user from turn-atomic history.
 * Applies optional TTL expiration, prunes intermediate tool-call/tool-result messages so
 * stale tool payloads are not replayed, and degrades gracefully to an empty array on read failures.
 */

import type { AssistantTextMessage, Message, UserMessage } from "../entities/Message";
import type { DialogueTurnRepositoryPort } from "../ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../ports/LoggerPort";

export interface ConversationContextConfig {
	readonly maxTurns?: number;
	readonly ttlMs?: number;
}

function isConversationalMessage(message: Message): message is UserMessage | AssistantTextMessage {
	return (
		message.role === "user" || (message.role === "assistant" && message.toolCalls === undefined)
	);
}

export class ConversationContextLoader {
	private readonly maxTurns: number;
	private readonly ttlMs?: number;

	constructor(
		private readonly turnRepository: DialogueTurnRepositoryPort,
		private readonly logger: LoggerPort,
		config?: ConversationContextConfig,
	) {
		this.maxTurns = config?.maxTurns ?? 10;
		this.ttlMs = config?.ttlMs;
	}

	async loadContext(userId: number): Promise<Message[]> {
		try {
			const turns = await this.turnRepository.getRecentTurns(userId, this.maxTurns);
			const cutoffTime = this.ttlMs !== undefined ? Date.now() - this.ttlMs : undefined;
			const freshTurns =
				cutoffTime !== undefined
					? turns.filter((turn) => turn.completedAt.getTime() >= cutoffTime)
					: turns;
			return freshTurns.flatMap((turn) => turn.messages.filter(isConversationalMessage));
		} catch (error) {
			this.logger.warn(
				"Failed to load conversation history from database, proceeding with empty context",
				{ error, userId },
			);
			return [];
		}
	}
}
