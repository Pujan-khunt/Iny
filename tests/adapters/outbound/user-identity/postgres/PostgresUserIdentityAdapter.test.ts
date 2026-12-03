import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PostgresUserIdentityAdapter } from "../../../../../src/adapters/outbound/user-identity/postgres/PostgresUserIdentityAdapter";
import { users } from "../../../../../src/adapters/outbound/user-identity/postgres/schema";
import { createPostgresTestDb } from "../../../../helpers/postgresTestDb";

describe("PostgresUserIdentityAdapter", () => {
	const { db, sqlClient, close } = createPostgresTestDb();
	const adapter = new PostgresUserIdentityAdapter(db);

	beforeEach(async () => {
		// TRUNCATE TABLE removes all rows, RESTART IDENTITY resets id back to 1,
		// and CASCADE clears any dependent foreign-key tables automatically.
		await sqlClient`TRUNCATE TABLE users RESTART IDENTITY CASCADE`;
	});

	afterAll(async () => {
		await close();
	});

	it("enrolls a new student with default vendor cheftalk_regular and returns their id", async () => {
		const userId = await adapter.findOrCreateUser({
			lidJid: "123456789@lid",
			phoneNumber: "919876543210",
			name: "Pujan",
		});

		const rows = await db.select().from(users);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: userId,
			lidJid: "123456789@lid",
			phoneNumber: "919876543210",
			name: "Pujan",
			defaultVendor: "cheftalk_regular",
		});
	});

	it("backfills missing fields on conflicting lidJid without overwriting existing phoneNumber or name", async () => {
		const firstId = await adapter.findOrCreateUser({
			lidJid: "student@lid",
		});

		const backfillId = await adapter.findOrCreateUser({
			lidJid: "student@lid",
			phoneNumber: "919876543210",
			name: "Saved Name",
		});

		const subsequentId = await adapter.findOrCreateUser({
			lidJid: "student@lid",
			phoneNumber: "910000000000",
			name: "Different WhatsApp PushName",
		});

		expect(backfillId).toBe(firstId);
		expect(subsequentId).toBe(firstId);

		const rows = await db.select().from(users);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: firstId,
			lidJid: "student@lid",
			phoneNumber: "919876543210",
			name: "Saved Name",
		});
	});

	const blankNameCases = [
		{ label: "empty string", value: "" },
		{ label: "whitespace-only string", value: "   \t " },
		{ label: "null", value: null },
		{ label: "undefined", value: undefined },
	];

	it.each(blankNameCases)(
		"normalizes $label in name to null so later messages can backfill it",
		async ({ value }) => {
			await adapter.findOrCreateUser({
				lidJid: "blank-name@lid",
				name: value,
			});

			const initialRows = await db.select().from(users);
			expect(initialRows).toHaveLength(1);
			expect(initialRows[0]).toMatchObject({ name: null });

			await adapter.findOrCreateUser({
				lidJid: "blank-name@lid",
				name: " Rihany ",
			});

			const backfilledRows = await db.select().from(users);
			expect(backfilledRows).toHaveLength(1);
			expect(backfilledRows[0]).toMatchObject({ name: "Rihany" });
		},
	);

	it("allows distinct lidJid users to share the same phoneNumber without a conflict error", async () => {
		const firstId = await adapter.findOrCreateUser({
			lidJid: "111@lid",
			phoneNumber: "919876543210",
			name: "First LID",
		});
		const secondId = await adapter.findOrCreateUser({
			lidJid: "222@lid",
			phoneNumber: "919876543210",
			name: "Second LID",
		});

		expect(secondId).not.toBe(firstId);
	});

	it("getDefaultVendor returns the student's default vendor and null when not found", async () => {
		const userId = await adapter.findOrCreateUser({ lidJid: "vendor-read@lid" });

		expect(await adapter.getDefaultVendor(userId)).toBe("cheftalk_regular");
		expect(await adapter.getDefaultVendor(999_999)).toBeNull();
	});

	it("setDefaultVendor updates defaultVendor and returns null when not found", async () => {
		const userId = await adapter.findOrCreateUser({ lidJid: "vendor-update@lid" });

		expect(await adapter.setDefaultVendor(userId, "tcb")).toBe("tcb");
		expect(await adapter.getDefaultVendor(userId)).toBe("tcb");
		expect(await adapter.setDefaultVendor(999_999, "tcb")).toBeNull();
	});
});
