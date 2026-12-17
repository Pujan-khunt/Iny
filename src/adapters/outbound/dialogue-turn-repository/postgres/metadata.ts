/**
 * Pure projection helper extracting flat relational metadata columns from a `NewDialogueTurn`.
 * Enables SQL indexing and human inspection views without unpacking `messages` JSONB payloads.
 */

import type { NewDialogueTurn } from "../../../../core/entities/DialogueTurn";

export interface TurnMetadata {
	readonly userQuery: string;
	readonly assistantResponse: string;
	readonly toolNames: readonly string[];
	readonly reasoning: readonly string[];
}

/** Extracts relational query columns (`userQuery`, `assistantResponse`, `toolNames`, `reasoning`). */
export function extractTurnMetadata(turn: NewDialogueTurn): TurnMetadata {
	const first = turn.messages[0];
	if (!first || first.role !== "user") {
		throw new Error("Invalid turn: first message must be a user message");
	}

	const last = turn.messages[turn.messages.length - 1];
	if (!last || last.role !== "assistant" || last.toolCalls !== undefined) {
		throw new Error("Invalid turn: final message must be an assistant text message");
	}

	const toolNamesSet = new Set<string>();
	const reasoning: string[] = [];

	for (const msg of turn.messages) {
		if (msg.role !== "assistant") {
			continue;
		}

		if (msg.toolCalls) {
			for (const call of msg.toolCalls) {
				toolNamesSet.add(call.name);
			}
		}
		if (typeof msg.reasoning === "string" && msg.reasoning.trim() !== "") {
			reasoning.push(msg.reasoning);
		}
	}

	return {
		userQuery: first.content,
		assistantResponse: last.content,
		toolNames: Array.from(toolNamesSet),
		reasoning,
	};
}
