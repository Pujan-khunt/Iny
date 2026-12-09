import type { Vendor } from "../entities/MessMeal";

/** Identity attributes extracted from an inbound WhatsApp message for enrollment. */
export interface FindOrCreateUserParams {
	readonly lidJid: string;
	readonly phoneNumber?: string | null;
	readonly name?: string | null;
}

/** Outbound port for enrolling students and managing their default mess vendor. */
export interface UserIdentityPort {
	/** Resolves an existing student by canonical WhatsApp LID or creates one, backfilling missing phone/name non-destructively. */
	findOrCreateUser(params: FindOrCreateUserParams): Promise<number>;

	/** Fetches a student's default mess vendor by internal numeric ID, or `null` if unknown. */
	getDefaultVendor(userId: number): Promise<Vendor | null>;

	/** Updates a student's default mess vendor and returns it, or `null` if the user does not exist. */
	setDefaultVendor(userId: number, defaultVendor: Vendor): Promise<Vendor | null>;
}
