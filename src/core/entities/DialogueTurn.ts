/**
 * Pure domain entity representing a complete, atomic user-assistant exchange.
 * Stored and retrieved as an indivisible unit so tool-call sequences are never
 * split across context-window boundaries.
 */

import type { Message } from "./Message";

export interface DialogueTurn {
	readonly id: number;
	readonly userId: number;
	/**
	 * Ordered sequence of messages for this turn.
	 * Invariant: [UserMessage, ...(AssistantToolCallMessage + ToolResultMessage[])*, AssistantTextMessage]
	 */
	readonly messages: readonly Message[];
	/** Timestamp when Iny began processing the incoming user message. */
	readonly startedAt: Date;
	/** Timestamp when the final assistant response was delivered to the user. */
	readonly completedAt: Date;
}

/** Unpersisted dialogue turn before storage assigns its numeric `id`. */
export type NewDialogueTurn = Omit<DialogueTurn, "id">;

/** Validates structural and temporal invariants of a DialogueTurn. */
export function assertValidDialogueTurn(turn: NewDialogueTurn): void {
	const { messages, startedAt, completedAt } = turn;
	if (messages.length < 2) {
		throw new Error(`Invalid turn: expected at least 2 messages, got ${messages.length}`);
	}

	const first = messages[0];
	if (first.role !== "user") {
		throw new Error(`Invalid turn: first message must be UserMessage, got role '${first.role}'`);
	}

	const last = messages[messages.length - 1];
	if (last.role !== "assistant" || last.toolCalls !== undefined) {
		let got: string;
		if (last.role === "assistant") {
			got = "AssistantToolCallMessage";
		} else {
			got = `role '${last.role}'`;
		}
		throw new Error(`Invalid turn: final message must be AssistantTextMessage, got ${got}`);
	}

	if (Number.isNaN(startedAt.getTime()) || Number.isNaN(completedAt.getTime())) {
		throw new Error("Invalid turn: startedAt and completedAt must be valid Dates");
	}
	if (completedAt.getTime() < startedAt.getTime()) {
		throw new Error(
			`Invalid turn: completedAt cannot precede startedAt (${completedAt.toISOString()} < ${startedAt.toISOString()})`,
		);
	}
}
