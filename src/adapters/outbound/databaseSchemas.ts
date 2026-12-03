/**
 * Aggregates all PostgreSQL Drizzle table and enum definitions across outbound
 * adapters into a single schema map and exports the shared `Database` client type.
 * Keeps cross-adapter Drizzle schema wiring in one place outside `src/core/`.
 */
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as dialogueSchema from "./dialogue-turn-repository/postgres/schema";
import * as whatsappSchema from "./whatsapp/postgres/schema";
import * as userIdentitySchema from "./user-identity/postgres/schema";
import * as promptRegistrySchema from "./prompt-registry/postgres/schema";
import * as messSchema from "./mess/postgres/schema";

/** Aggregated drizzle schema mapping all database tables and enums. */
export const applicationSchema = {
	...dialogueSchema,
	...whatsappSchema,
	...userIdentitySchema,
	...promptRegistrySchema,
	...messSchema,
};

/** Shared Drizzle PostgreSQL client type accepted by all Postgres outbound adapters. */
export type Database = PostgresJsDatabase<typeof applicationSchema>;

/** Transaction handle yielded by `db.transaction(...)` across Postgres adapters. */
export type DatabaseTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
