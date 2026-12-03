/**
 * Drizzle PostgreSQL table definition for the `users` table.
 * Models open linked-identity (LID-first) self-enrollment on first contact
 * alongside persistent student preferences like default mess caterer.
 */

import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { messVendorEnum } from "../../mess/postgres/schema";

export const users = pgTable("users", {
	id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
	lidJid: text("lid_jid").notNull().unique(),
	phoneNumber: text("phone_number"),
	name: text("name"),
	defaultVendor: messVendorEnum("default_vendor").notNull().default("cheftalk_regular"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});
