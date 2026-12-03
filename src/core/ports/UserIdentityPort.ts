/**
 * Pure core outbound port for student identity enrollment and default mess vendor management.
 * Decouples inbound WhatsApp adapters and tools from PostgreSQL and Drizzle details
 * so domain orchestration remains database-agnostic and easy to test.
 */

import type { Vendor } from "../entities/MessMeal";

/** Identity attributes extracted from an inbound WhatsApp message for enrollment. */
export interface FindOrCreateUserParams {
	readonly lidJid: string;
	readonly phoneNumber?: string | null;
	readonly name?: string | null;
}

/** Outbound port for enrolling students and reading or updating their default mess vendor. */
export interface UserIdentityPort {
	/**
	 * Resolves an existing student by canonical WhatsApp LID or creates a new row on first contact.
	 * Non-destructively backfills missing phone number and display name without overwriting saved data.
	 *
	 * @param params - Canonical LID JID and optional sender metadata.
	 * @returns The internal numeric user ID for the enrolled student.
	 */
	findOrCreateUser(params: FindOrCreateUserParams): Promise<number>;

	/**
	 * Fetches a student's default mess vendor by internal numeric ID.
	 * Returns `null` when no user exists for the given ID; throws only on unexpected storage failures.
	 *
	 * @param userId - Internal numeric user ID.
	 * @returns Saved default mess vendor, or `null` if the user does not exist.
	 */
	getDefaultVendor(userId: number): Promise<Vendor | null>;

	/**
	 * Updates a student's default mess vendor and returns the persisted vendor.
	 * Returns `null` when no user exists for the given ID; throws only on unexpected storage failures.
	 *
	 * @param userId - Internal numeric user ID.
	 * @param defaultVendor - New default mess caterer to persist.
	 * @returns Updated default mess vendor, or `null` if the user does not exist.
	 */
	setDefaultVendor(userId: number, defaultVendor: Vendor): Promise<Vendor | null>;
}
