import {
	pgTable,
	bigint,
	text,
	varchar,
	timestamp,
	index,
	check,
	pgEnum,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { messVendorEnum } from "../../mess/postgres/schema";

export const userStatusEnum = pgEnum("user_status", ["active", "blocked"]);

export const users = pgTable(
	"users",
	{
		id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
		lidJid: text("lid_jid").notNull().unique(),
		pnJid: text("pn_jid").unique(),
		phoneNumber: text("phone_number").unique(),
		name: text("name"),
		batch: varchar("batch", { length: 16 }).notNull().default("2028"),
		vendor: messVendorEnum("vendor").notNull().default("cheftalk_regular"),
		status: userStatusEnum("status").notNull().default("active"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => [
		index("idx_users_status").on(table.status),
		check(
			"chk_users_phone_digits",
			sql`${table.phoneNumber} IS NULL OR ${table.phoneNumber} ~ '^[0-9]{7,15}$'`,
		),
	],
);

export type UserRow = typeof users.$inferSelect;
export type NewUserRow = typeof users.$inferInsert;
