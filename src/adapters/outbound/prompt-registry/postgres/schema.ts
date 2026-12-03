/**
 * Drizzle PostgreSQL table definition for versioned LLM prompts (`prompt_versions`).
 * Owned by the prompt-registry outbound adapter so any subsystem (such as mess ingestion)
 * can reference prompt versions without coupling prompt storage to a single domain.
 */

import {
	check,
	index,
	integer,
	pgTable,
	text,
	timestamp,
	unique,
	varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const promptVersions = pgTable(
	"prompt_versions",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		subsystem: varchar("subsystem", { length: 64 }).notNull(),
		name: varchar("name", { length: 64 }).notNull(),
		version: integer("version").notNull(),
		sha256: varchar("sha256", { length: 64 }).notNull(),
		content: text("content").notNull(),
		changelog: text("changelog").array().notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(t) => [
		unique("uq_prompt_subsystem_name_version").on(t.subsystem, t.name, t.version),
		unique("uq_prompt_subsystem_name_hash").on(t.subsystem, t.name, t.sha256),
		check("chk_prompt_version_positive", sql`${t.version} >= 1`),
		check("chk_prompt_changelog_not_empty", sql`array_length(${t.changelog}, 1) > 0`),
		index("idx_prompt_versions_lookup").on(t.subsystem, t.name, t.version.desc()),
	],
);
