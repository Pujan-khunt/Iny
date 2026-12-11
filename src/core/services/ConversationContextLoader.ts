/**
 * Loads recent conversational context messages for a user from turn-atomic history.
 * Applies TTL expiration, preserves tool-call records while compacting historical
 * tool-result payloads, and degrades gracefully to an empty array on read failures.
 */

import type { DialogueTurn } from "../entities/DialogueTurn";
import type { Message } from "../entities/Message";
import type { DialogueTurnRepositoryPort } from "../ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../ports/LoggerPort";

const DEFAULT_MAX_TURNS = 10;
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const OMITTED_TOOL_RESULT_CONTENT = "[Tool output omitted from history]";

export interface ConversationContextConfig {
	readonly maxTurns?: number;
	readonly ttlMs?: number;
}

function compactHistoricalMessage(message: Message): Message {
	if (message.role === "tool") {
		return {
			...message,
			content: OMITTED_TOOL_RESULT_CONTENT,
		};
	}
	return message;
}

function extractTurnMessages(turn: DialogueTurn): readonly Message[] {
	return turn.messages.map(compactHistoricalMessage);
}

export class ConversationContextLoader {
	private readonly maxTurns: number;
	private readonly ttlMs: number;

	constructor(
		private readonly turnRepository: DialogueTurnRepositoryPort,
		config?: ConversationContextConfig,
	) {
		this.maxTurns = config?.maxTurns ?? DEFAULT_MAX_TURNS;
		this.ttlMs = config?.ttlMs ?? DEFAULT_TTL_MS;
	}

	async loadContext(userId: number, log: LoggerPort): Promise<Message[]> {
		try {
			const turns = await this.turnRepository.getRecentTurns(userId, this.maxTurns);
			const cutoffTime = Date.now() - this.ttlMs;

			return turns
				.filter((turn) => turn.completedAt.getTime() >= cutoffTime)
				.flatMap(extractTurnMessages);
		} catch (error) {
			log.warn("Failed to load conversation history from database, proceeding with empty context", {
				error,
				userId,
			});
			return [];
		}
	}
}
