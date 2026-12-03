/**
 * PostgreSQL and Drizzle adapter implementing `UserIdentityPort`.
 * Performs atomic LID-first upsert enrollment and reads or updates a student's default mess vendor.
 */

import { eq, sql } from "drizzle-orm";
import type { Database } from "../../databaseSchemas";
import { users } from "./schema";
import type { Vendor } from "../../../../core/entities/MessMeal";
import type {
	FindOrCreateUserParams,
	UserIdentityPort,
} from "../../../../core/ports/UserIdentityPort";

/**
 * Normalizes blank or whitespace-only text to `null`.
 * SQL `COALESCE` treats `""` as non-NULL, so storing empty strings (for example from a blank
 * WhatsApp `pushName`) would permanently block later backfill of a real name.
 */
function toNonEmptyText(value?: string | null): string | null {
	if (value == null) return null;
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

/** PostgreSQL implementation of `UserIdentityPort` backed by the `users` table. */
export class PostgresUserIdentityAdapter implements UserIdentityPort {
	constructor(private readonly db: Database) {}

	/**
	 * Inserts a student keyed by `lidJid` or returns the existing numeric ID on conflict.
	 * Backfills `phoneNumber` and `name` only while the stored column is still `NULL`.
	 */
	async findOrCreateUser(params: FindOrCreateUserParams): Promise<number> {
		const rows = await this.db
			.insert(users)
			.values({
				lidJid: params.lidJid,
				phoneNumber: params.phoneNumber ?? null,
				name: toNonEmptyText(params.name),
			})
			.onConflictDoUpdate({
				target: users.lidJid,
				set: {
					phoneNumber: sql`COALESCE(users.phone_number, EXCLUDED.phone_number)`,
					name: sql`COALESCE(users.name, EXCLUDED.name)`,
				},
			})
			.returning({ id: users.id });

		const row = rows[0];
		if (!row) {
			throw new Error("Failed to find or create user: no row returned from database");
		}
		return row.id;
	}

	/**
	 * Fetches `defaultVendor` for `userId`, or returns `null` when no row matches.
	 */
	async getDefaultVendor(userId: number): Promise<Vendor | null> {
		const rows = await this.db
			.select({ defaultVendor: users.defaultVendor })
			.from(users)
			.where(eq(users.id, userId))
			.limit(1);

		return rows[0]?.defaultVendor ?? null;
	}

	/**
	 * Updates `defaultVendor` for `userId` and returns the updated vendor,
	 * or `null` when no row matches `userId`.
	 */
	async setDefaultVendor(userId: number, defaultVendor: Vendor): Promise<Vendor | null> {
		const rows = await this.db
			.update(users)
			.set({ defaultVendor })
			.where(eq(users.id, userId))
			.returning({ defaultVendor: users.defaultVendor });

		return rows[0]?.defaultVendor ?? null;
	}
}
