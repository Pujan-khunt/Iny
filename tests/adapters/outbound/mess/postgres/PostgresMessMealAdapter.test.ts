import { describe, it, expect, beforeEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { PostgresMessMealAdapter } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessMealAdapter";
import { MessMealEntity } from "../../../../../src/core/entities/MessMealEntity";
import { messInbox, messMeals } from "../../../../../src/adapters/outbound/mess/postgres/schema";

describe("PostgresMessMealAdapter", () => {
	let db: any;
	let adapter: PostgresMessMealAdapter;

	beforeEach(() => {
		const memDb = newDb();
		memDb.public.none(`
			CREATE TYPE mess_inbox_status AS ENUM ('queued', 'processing', 'completed', 'failed', 'deleted');
			CREATE TYPE mess_inbox_message_type AS ENUM ('text', 'media');
			CREATE TYPE mess_slot AS ENUM ('breakfast', 'lunch', 'dinner');
			CREATE TYPE mess_vendor AS ENUM ('cheftalk_regular', 'cheftalk_jain', 'tcb');
			CREATE TYPE mess_meal_status AS ENUM ('active', 'superseded', 'deleted');

			CREATE TABLE mess_inbox (
				id VARCHAR(64) PRIMARY KEY,
				sender VARCHAR(128) NOT NULL,
				sent_at TIMESTAMPTZ NOT NULL,
				received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				processed_at TIMESTAMPTZ,
				edited_at TIMESTAMPTZ,
				deleted_at TIMESTAMPTZ,
				status mess_inbox_status NOT NULL DEFAULT 'queued',
				attempt_count INTEGER NOT NULL DEFAULT 0,
				message_type mess_inbox_message_type NOT NULL,
				text_body TEXT,
				media_buffer BYTEA,
				media_mime_type VARCHAR(128)
			);

			CREATE TABLE mess_meals (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor NOT NULL,
				items TEXT[] NOT NULL,
				status mess_meal_status NOT NULL DEFAULT 'active',
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				retired_at TIMESTAMPTZ,
				superseded_by VARCHAR(64) REFERENCES mess_inbox(id)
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
		adapter = new PostgresMessMealAdapter(db);
	});

	async function insertInboxMessage(
		id: string,
		status: "queued" | "processing" | "completed" | "failed" | "deleted" = "completed",
	) {
		await db.insert(messInbox).values({
			id,
			sender: "admin@s.whatsapp.net",
			sentAt: new Date("2026-11-20T10:00:00.000Z"),
			messageType: "text",
			textBody: "Meal update",
			status,
		});
	}

	async function insertMeal(params: {
		messageId: string;
		mealDate: string;
		mealSlot: "breakfast" | "lunch" | "dinner";
		vendor: "cheftalk_regular" | "cheftalk_jain" | "tcb";
		items: string[];
		status?: "active" | "superseded" | "deleted";
		retiredAt?: Date | null;
		supersededBy?: string | null;
	}) {
		await db.insert(messMeals).values({
			messageId: params.messageId,
			mealDate: params.mealDate,
			mealSlot: params.mealSlot,
			vendor: params.vendor,
			items: params.items,
			status: params.status ?? "active",
			retiredAt: params.retiredAt ?? null,
			supersededBy: params.supersededBy ?? null,
		});
	}

	describe("rollbackRevokedMeals", () => {
		it("performs slot-granular rollback: resurrects superseded meal for revoked message", async () => {
			await insertInboxMessage("msg_1");
			await insertInboxMessage("msg_2");

			await insertMeal({
				messageId: "msg_1",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Dal Makhani", "Jeera Rice"],
				status: "superseded",
				retiredAt: new Date("2026-11-20T11:00:00Z"),
				supersededBy: "msg_2",
			});

			await insertMeal({
				messageId: "msg_1",
				mealDate: "2026-11-23",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Rajma", "Chawal"],
				status: "active",
			});

			await insertMeal({
				messageId: "msg_2",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Paneer Butter Masala", "Roti"],
				status: "active",
			});

			const resurrected = await adapter.rollbackRevokedMeals("msg_2");
			expect(resurrected).toBe(1);

			const msg2Meals = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_2"));
			expect(msg2Meals[0].status).toBe("deleted");
			expect(msg2Meals[0].retiredAt).not.toBeNull();

			const msg1Meals = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_1"));

			const tueLunch = msg1Meals.find((m: any) => m.mealDate === "2026-11-24");
			expect(tueLunch.status).toBe("active");
			expect(tueLunch.retiredAt).toBeNull();
			expect(tueLunch.supersededBy).toBeNull();

			const monLunch = msg1Meals.find((m: any) => m.mealDate === "2026-11-23");
			expect(monLunch.status).toBe("active");
			expect(monLunch.retiredAt).toBeNull();
		});

		it("skips dead tombstone ancestors when predecessor message was deleted in inbox", async () => {
			await insertInboxMessage("msg_1", "completed");
			await insertInboxMessage("msg_2", "deleted");
			await insertInboxMessage("msg_3", "completed");

			await insertMeal({
				messageId: "msg_1",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Base Lunch"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_2",
			});

			await insertMeal({
				messageId: "msg_2",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Tombstone Lunch"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_3",
			});

			await insertMeal({
				messageId: "msg_3",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Latest Lunch"],
				status: "active",
			});

			const resurrected = await adapter.rollbackRevokedMeals("msg_3");
			expect(resurrected).toBe(1);

			const msg1Meal = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_1"));
			expect(msg1Meal[0].status).toBe("active");
			expect(msg1Meal[0].retiredAt).toBeNull();
			expect(msg1Meal[0].supersededBy).toBeNull();

			const msg2Meal = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_2"));
			expect(msg2Meal[0].status).toBe("superseded");
		});

		it("stops at maxDepth boundary without resurrecting older ancestors", async () => {
			await insertInboxMessage("msg_0", "completed");
			await insertInboxMessage("msg_1", "deleted");
			await insertInboxMessage("msg_2", "deleted");
			await insertInboxMessage("msg_3", "completed");

			await insertMeal({
				messageId: "msg_0",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Root Meal"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_1",
			});

			await insertMeal({
				messageId: "msg_1",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Dead Step 1"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_2",
			});

			await insertMeal({
				messageId: "msg_2",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Dead Step 2"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_3",
			});

			await insertMeal({
				messageId: "msg_3",
				mealDate: "2026-11-24",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Current Active Meal"],
				status: "active",
			});

			const resurrected = await adapter.rollbackRevokedMeals("msg_3", 2);
			expect(resurrected).toBe(0);

			const msg0Meal = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_0"));
			expect(msg0Meal[0].status).toBe("superseded");
		});

		it("returns 0 resurrected meals when target message has no predecessors", async () => {
			await insertInboxMessage("msg_root");
			await insertMeal({
				messageId: "msg_root",
				mealDate: "2026-11-25",
				mealSlot: "dinner",
				vendor: "tcb",
				items: ["Biryani"],
				status: "active",
			});

			const resurrected = await adapter.rollbackRevokedMeals("msg_root");
			expect(resurrected).toBe(0);

			const rootMeal = await db.select().from(messMeals).where(eq(messMeals.messageId, "msg_root"));
			expect(rootMeal[0].status).toBe("deleted");
			expect(rootMeal[0].retiredAt).not.toBeNull();
		});
	});

	describe("getResolvedMeal", () => {
		it("returns matching active meal as MessMealEntity", async () => {
			await insertInboxMessage("msg_query");
			await insertMeal({
				messageId: "msg_query",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Paneer", "Rice", "Roti"],
				status: "active",
			});

			const result = await adapter.getResolvedMeal({
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
			});

			expect(result).toBeInstanceOf(MessMealEntity);
			expect(result?.mealDate).toBe("2026-11-20");
			expect(result?.mealSlot).toBe("lunch");
			expect(result?.vendor).toBe("cheftalk_regular");
			expect(result?.items).toEqual(["Paneer", "Rice", "Roti"]);
			expect(result?.sourceMessageId).toBe("msg_query");
			expect(result?.status).toBe("active");
		});

		it("returns null if meal slot does not match", async () => {
			await insertInboxMessage("msg_query_slot");
			await insertMeal({
				messageId: "msg_query_slot",
				mealDate: "2026-11-20",
				mealSlot: "breakfast",
				vendor: "cheftalk_regular",
				items: ["Poha"],
				status: "active",
			});

			const result = await adapter.getResolvedMeal({
				mealDate: "2026-11-20",
				mealSlot: "lunch",
			});

			expect(result).toBeNull();
		});

		it("returns null when only superseded or deleted records exist", async () => {
			await insertInboxMessage("msg_superseded");
			await insertInboxMessage("msg_next");
			await insertMeal({
				messageId: "msg_superseded",
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				vendor: "tcb",
				items: ["Khichdi"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_next",
			});

			const result = await adapter.getResolvedMeal({
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				vendor: "tcb",
			});

			expect(result).toBeNull();
		});
	});

	describe("getActiveMealsForDate", () => {
		it("returns all active meals for specified date mapped to MessMealEntity array", async () => {
			await insertInboxMessage("msg_date");
			await insertInboxMessage("msg_other");
			await insertMeal({
				messageId: "msg_date",
				mealDate: "2026-11-21",
				mealSlot: "breakfast",
				vendor: "cheftalk_regular",
				items: ["Idli", "Sambar"],
				status: "active",
			});
			await insertMeal({
				messageId: "msg_date",
				mealDate: "2026-11-21",
				mealSlot: "lunch",
				vendor: "cheftalk_regular",
				items: ["Chole", "Bhature"],
				status: "active",
			});
			await insertMeal({
				messageId: "msg_date",
				mealDate: "2026-11-21",
				mealSlot: "dinner",
				vendor: "tcb",
				items: ["South Indian Thali"],
				status: "superseded",
				retiredAt: new Date(),
				supersededBy: "msg_other",
			});

			const results = await adapter.getActiveMealsForDate("2026-11-21");
			expect(results).toHaveLength(2);
			expect(results.every((r) => r instanceof MessMealEntity)).toBe(true);
			expect(results.map((r) => r.mealSlot)).toEqual(["breakfast", "lunch"]);
		});

		it("returns empty array when date has no active meals", async () => {
			const results = await adapter.getActiveMealsForDate("2099-01-01");
			expect(results).toEqual([]);
		});
	});
});
