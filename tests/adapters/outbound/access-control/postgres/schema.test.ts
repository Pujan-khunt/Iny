import { describe, it, expect } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
	users,
	userStatusEnum,
} from "../../../../../src/adapters/outbound/access-control/postgres/schema";

describe("users Drizzle Schema", () => {
	it("should define the table with the correct name and columns", () => {
		const config = getTableConfig(users);
		expect(config.name).toBe("users");

		const columns = getTableColumns(users);
		expect(columns.id).toBeDefined();
		expect(columns.lidJid).toBeDefined();
		expect(columns.pnJid).toBeDefined();
		expect(columns.phoneNumber).toBeDefined();
		expect(columns.name).toBeDefined();
		expect(columns.batch).toBeDefined();
		expect(columns.vendor).toBeDefined();
		expect(columns.status).toBeDefined();
		expect(columns.createdAt).toBeDefined();

		expect(columns.id.primary).toBe(true);
		expect(columns.id.notNull).toBe(true);
		expect(columns.lidJid.notNull).toBe(true);
		expect(columns.pnJid.notNull).toBe(false);
		expect(columns.phoneNumber.notNull).toBe(false);
		expect(columns.batch.notNull).toBe(true);
		expect(columns.batch.default).toBe("2028");
		expect(columns.vendor.notNull).toBe(true);
		expect(columns.vendor.default).toBe("cheftalk_regular");
		expect(columns.status.notNull).toBe(true);
		expect(columns.status.default).toBe("active");
		expect(columns.createdAt.notNull).toBe(true);
	});

	it("should define index on status", () => {
		const config = getTableConfig(users);
		const indexNames = config.indexes.map((idx) => idx.config.name);
		expect(indexNames).toContain("idx_users_status");

		const statusIdx = config.indexes.find((idx) => idx.config.name === "idx_users_status");
		expect(statusIdx?.config.unique).toBe(false);
	});

	it("should define check constraint for phone digits", () => {
		const config = getTableConfig(users);
		const checkNames = config.checks.map((chk) => chk.name);
		expect(checkNames).toContain("chk_users_phone_digits");
	});

	it("should define userStatusEnum with active and blocked values", () => {
		expect(userStatusEnum.enumValues).toEqual(["active", "blocked"]);
	});
});
