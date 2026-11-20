import { eq, sql } from "drizzle-orm";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { users } from "./schema";
import {
	UserIdentityPort,
	UserPreferences,
	ResolveAndEnrollParams,
} from "../../../../core/ports/UserIdentityPort";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PgDb = NodePgDatabase<any> | PostgresJsDatabase<any>;

/**
 * PostgreSQL adapter implementing UserIdentityPort for LID-first JIT enrollment and preferences.
 */
export class PostgresUserIdentityAdapter implements UserIdentityPort {
	constructor(private readonly db: PgDb) {}

	/**
	 * Atomically enrolls or enriches a user by linked identity (LID).
	 * Preserves blocked status and non-destructively updates phone number and profile name.
	 */
	async resolveAndEnrollUser(params: ResolveAndEnrollParams): Promise<{
		id: number;
		status: "active" | "blocked";
	}> {
		const rows = await this.db
			.insert(users)
			.values({
				lidJid: params.lidJid,
				pnJid: params.pnJid ?? null,
				phoneNumber: params.phoneNumber ?? null,
				name: params.name ?? null,
				batch: "2028",
				vendor: "cheftalk_regular",
				status: "active",
			})
			.onConflictDoUpdate({
				target: users.lidJid,
				set: {
					pnJid: sql`COALESCE(users.pn_jid, EXCLUDED.pn_jid)`,
					phoneNumber: sql`COALESCE(users.phone_number, EXCLUDED.phone_number)`,
					name: sql`COALESCE(EXCLUDED.name, users.name)`,
				},
			})
			.returning();

		const row = rows[0];
		if (!row) {
			throw new Error("Failed to enroll user: no row returned from database");
		}
		return { id: Number(row.id), status: row.status };
	}

	/**
	 * Retrieves student batch, vendor, and name preferences by user id. Throws if user not found.
	 */
	async getUserPreferences(userId: number): Promise<UserPreferences> {
		const rows = await this.db
			.select({
				batch: users.batch,
				vendor: users.vendor,
				name: users.name,
			})
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);

		const user = rows[0];
		if (!user) {
			throw new Error(`User not found: ${userId}`);
		}
		return user;
	}

	/**
	 * Updates provided student preferences by user id. Throws if user not found.
	 */
	async setUserPreferences(
		userId: number,
		updates: Partial<UserPreferences>,
	): Promise<UserPreferences> {
		const setVals: Partial<typeof users.$inferInsert> = {};
		if (updates.batch !== undefined) setVals.batch = updates.batch;
		if (updates.vendor !== undefined) setVals.vendor = updates.vendor;
		if (updates.name !== undefined) setVals.name = updates.name;

		if (Object.keys(setVals).length === 0) {
			return this.getUserPreferences(userId);
		}

		const rows = await this.db.update(users).set(setVals).where(eq(users.id, userId)).returning();

		const updated = rows[0];
		if (!updated) {
			throw new Error(`User not found: ${userId}`);
		}
		return {
			batch: updated.batch,
			vendor: updated.vendor,
			name: updated.name,
		};
	}
}
