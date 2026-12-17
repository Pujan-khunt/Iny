/**
 * PostgreSQL and Drizzle adapter implementing `DialogueTurnRepositoryPort`.
 * Persists atomic dialogue turns under the Hybrid Envelope pattern and revives JSONB timestamps.
 */

import { desc, eq } from "drizzle-orm";
import {
	assertValidDialogueTurn,
	type DialogueTurn,
	type NewDialogueTurn,
} from "../../../../core/entities/DialogueTurn";
import type { Message } from "../../../../core/entities/Message";
import type { DialogueTurnRepositoryPort } from "../../../../core/ports/DialogueTurnRepositoryPort";
import type { LoggerPort } from "../../../../core/ports/LoggerPort";
import type { Database } from "../../databaseSchemas";
import { extractTurnMetadata } from "./metadata";
import { dialogueTurns } from "./schema";

export class PostgresDialogueTurnRepository implements DialogueTurnRepositoryPort {
	constructor(
		private readonly db: Database,
		private readonly logger: LoggerPort,
	) {}

	/** Retrieves the latest `maxTurns` completed turns for a user, ordered oldest to newest. */
	async getRecentTurns(userId: number, maxTurns: number): Promise<readonly DialogueTurn[]> {
		if (maxTurns <= 0) {
			return [];
		}

		const rows = await this.db
			.select()
			.from(dialogueTurns)
			.where(eq(dialogueTurns.userId, userId))
			.orderBy(desc(dialogueTurns.completedAt), desc(dialogueTurns.id))
			.limit(maxTurns);

		const turns: DialogueTurn[] = rows.map((row) => ({
			id: row.id,
			userId: row.userId,
			messages: row.messages.map((m: Message) =>
				// JSONB serializes Date to ISO strings, whereas startedAt/completedAt come back as Date from timestamptz.
				m.role === "user" ? { ...m, timestamp: new Date(m.timestamp) } : m,
			),
			startedAt: row.startedAt,
			completedAt: row.completedAt,
		}));

		return turns.reverse();
	}

	/** Validates domain invariants, extracts relational metadata, and inserts a completed turn. */
	async saveTurn(turn: NewDialogueTurn): Promise<void> {
		assertValidDialogueTurn(turn);
		const { userQuery, assistantResponse, toolNames, reasoning } = extractTurnMetadata(turn);

		const [inserted] = await this.db
			.insert(dialogueTurns)
			.values({
				userId: turn.userId,
				userQuery,
				assistantResponse,
				toolNames: [...toolNames],
				reasoning: [...reasoning],
				startedAt: turn.startedAt,
				completedAt: turn.completedAt,
				messages: turn.messages,
			})
			.returning({ id: dialogueTurns.id });

		this.logger.debug("Saved dialogue turn to PostgreSQL", {
			turnId: inserted.id,
			userId: turn.userId,
		});
	}
}
