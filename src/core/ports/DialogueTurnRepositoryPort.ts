import type { DialogueTurn, NewDialogueTurn } from "../entities/DialogueTurn";

/**
 * Outbound port for persisting and retrieving turn-atomic conversation history.
 * Decouples core conversation orchestration from concrete persistence details.
 */
export interface DialogueTurnRepositoryPort {
	/**
	 * Retrieves the most recent completed dialogue turns for a user,
	 * ordered chronologically from oldest to newest.
	 */
	getRecentTurns(userId: number, maxTurns: number): Promise<readonly DialogueTurn[]>;

	/** Atomically persists a completed dialogue turn satisfying domain invariants. */
	saveTurn(turn: NewDialogueTurn): Promise<void>;
}
