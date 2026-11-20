import { describe, it, expect, beforeEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { PostgresUserIdentityAdapter } from "../../../../../src/adapters/outbound/access-control/postgres/PostgresUserIdentityAdapter";
import { users } from "../../../../../src/adapters/outbound/access-control/postgres/schema";
import { eq } from "drizzle-orm";

describe("PostgresUserIdentityAdapter", () => {
	let memDb: any;
	let db: any;
	let adapter: PostgresUserIdentityAdapter;

	beforeEach(() => {
		memDb = newDb();
		memDb.public.none(`
			CREATE TYPE user_status AS ENUM ('active', 'blocked');
			CREATE TYPE mess_vendor AS ENUM ('cheftalk_regular', 'cheftalk_jain', 'tcb');
			CREATE TABLE users (
				id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
				lid_jid TEXT NOT NULL UNIQUE,
				pn_jid TEXT UNIQUE,
				phone_number TEXT UNIQUE,
				name TEXT,
				batch VARCHAR(16) NOT NULL DEFAULT '2028',
				vendor mess_vendor NOT NULL DEFAULT 'cheftalk_regular',
				status user_status NOT NULL DEFAULT 'active',
				created_at TIMESTAMPTZ NOT NULL DEFAULT now()
			);
		`);

		const { Pool } = memDb.adapters.createPg();
		const pool = new Pool();
		const origQuery = pool.query.bind(pool);
		pool.query = async function (queryTextOrConfig: any, values: any, callback: any) {
			let isRowModeArray = false;
			if (typeof queryTextOrConfig === "object" && queryTextOrConfig !== null) {
				if (queryTextOrConfig.rowMode === "array") {
					isRowModeArray = true;
					delete queryTextOrConfig.rowMode;
				}
				delete queryTextOrConfig.types;
			}
			const result = await origQuery(queryTextOrConfig, values, callback);
			if (isRowModeArray && result && Array.isArray(result.rows)) {
				result.rows = result.rows.map((row: any) => Object.values(row));
			}
			return result;
		};

		db = drizzle(pool);
		adapter = new PostgresUserIdentityAdapter(db);
	});

	it("resolveAndEnrollUser atomically inserts new student with defaults", async () => {
		const res = await adapter.resolveAndEnrollUser({
			lidJid: "123456789@lid",
			pnJid: "919876543210@s.whatsapp.net",
			phoneNumber: "919876543210",
			name: "Pujan",
		});

		expect(res.id).toBeDefined();
		expect(typeof res.id).toBe("number");
		expect(res.status).toBe("active");

		const rows = await db.select().from(users).where(eq(users.id, res.id));
		expect(rows).toHaveLength(1);
		expect(rows[0].lidJid).toBe("123456789@lid");
		expect(rows[0].pnJid).toBe("919876543210@s.whatsapp.net");
		expect(rows[0].phoneNumber).toBe("919876543210");
		expect(rows[0].name).toBe("Pujan");
		expect(rows[0].batch).toBe("2028");
		expect(rows[0].vendor).toBe("cheftalk_regular");
		expect(rows[0].status).toBe("active");
	});

	it("resolveAndEnrollUser is idempotent on conflicting lidJid and performs non-destructive enrichment", async () => {
		const first = await adapter.resolveAndEnrollUser({
			lidJid: "conflicting@lid",
			name: "Initial Name",
		});

		expect(first.status).toBe("active");

		// Second arrival with phone number and updated name, but omitting pnJid
		const second = await adapter.resolveAndEnrollUser({
			lidJid: "conflicting@lid",
			phoneNumber: "919999999999",
			name: "Updated Name",
		});

		expect(second.id).toBe(first.id);
		expect(second.status).toBe("active");

		const rows = await db.select().from(users).where(eq(users.id, first.id));
		expect(rows).toHaveLength(1);
		expect(rows[0].phoneNumber).toBe("919999999999");
		expect(rows[0].name).toBe("Updated Name");

		// Third arrival with no name (undefined/null) - should preserve existing name
		const third = await adapter.resolveAndEnrollUser({
			lidJid: "conflicting@lid",
			pnJid: "919999999999@s.whatsapp.net",
		});

		expect(third.id).toBe(first.id);

		const updatedRows = await db.select().from(users).where(eq(users.id, first.id));
		expect(updatedRows[0].pnJid).toBe("919999999999@s.whatsapp.net");
		expect(updatedRows[0].phoneNumber).toBe("919999999999");
		expect(updatedRows[0].name).toBe("Updated Name");
	});

	it("resolveAndEnrollUser preserves existing blocked status on subsequent arrivals", async () => {
		const enrolled = await adapter.resolveAndEnrollUser({
			lidJid: "abusive@lid",
			name: "Bad Actor",
		});

		// Admin blocks the user
		await db.update(users).set({ status: "blocked" }).where(eq(users.id, enrolled.id));

		// User sends another message
		const subsequent = await adapter.resolveAndEnrollUser({
			lidJid: "abusive@lid",
			name: "Bad Actor Returning",
		});

		expect(subsequent.id).toBe(enrolled.id);
		expect(subsequent.status).toBe("blocked");

		const rows = await db.select().from(users).where(eq(users.id, enrolled.id));
		expect(rows[0].status).toBe("blocked");
	});

	it("getUserPreferences returns batch, vendor, name and throws for nonexistent user", async () => {
		const enrolled = await adapter.resolveAndEnrollUser({
			lidJid: "prefs@lid",
			name: "Pref User",
		});

		const prefs = await adapter.getUserPreferences(enrolled.id);
		expect(prefs).toEqual({
			batch: "2028",
			vendor: "cheftalk_regular",
			name: "Pref User",
		});

		await expect(adapter.getUserPreferences(999999)).rejects.toThrow("User not found: 999999");
	});

	it("setUserPreferences updates partial fields and returns updated preferences", async () => {
		const enrolled = await adapter.resolveAndEnrollUser({
			lidJid: "mutate@lid",
			name: "Mutate User",
		});

		const updated1 = await adapter.setUserPreferences(enrolled.id, {
			batch: "2029 C",
			vendor: "tcb",
		});
		expect(updated1).toEqual({
			batch: "2029 C",
			vendor: "tcb",
			name: "Mutate User",
		});

		const updated2 = await adapter.setUserPreferences(enrolled.id, {
			vendor: "cheftalk_jain",
			name: "Renamed User",
		});
		expect(updated2).toEqual({
			batch: "2029 C",
			vendor: "cheftalk_jain",
			name: "Renamed User",
		});

		// Empty update returns current preferences
		const updated3 = await adapter.setUserPreferences(enrolled.id, {});
		expect(updated3).toEqual({
			batch: "2029 C",
			vendor: "cheftalk_jain",
			name: "Renamed User",
		});

		await expect(adapter.setUserPreferences(999999, { batch: "2028" })).rejects.toThrow(
			"User not found: 999999",
		);
	});
});
