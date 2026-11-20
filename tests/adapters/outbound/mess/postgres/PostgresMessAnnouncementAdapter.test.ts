import { describe, it, expect, beforeEach } from "vitest";
import { newDb } from "pg-mem";
import { drizzle } from "drizzle-orm/node-postgres";
import { PostgresMessAnnouncementAdapter } from "../../../../../src/adapters/outbound/mess/postgres/PostgresMessAnnouncementAdapter";
import { MessAnnouncementEntity } from "../../../../../src/core/entities/MessAnnouncementEntity";
import {
	messInbox,
	messAnnouncements,
} from "../../../../../src/adapters/outbound/mess/postgres/schema";

describe("PostgresMessAnnouncementAdapter", () => {
	let db: any;
	let adapter: PostgresMessAnnouncementAdapter;

	beforeEach(() => {
		const memDb = newDb();
		memDb.public.none(`
			CREATE TYPE mess_inbox_status AS ENUM ('queued', 'processing', 'completed', 'failed', 'deleted');
			CREATE TYPE mess_inbox_message_type AS ENUM ('text', 'media');
			CREATE TYPE mess_slot AS ENUM ('breakfast', 'lunch', 'dinner');
			CREATE TYPE mess_vendor AS ENUM ('cheftalk_regular', 'cheftalk_jain', 'tcb');
			CREATE TYPE mess_announcement_type AS ENUM ('location_split', 'timing_adjustment', 'dish_update', 'meal_swap');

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

			CREATE TABLE mess_announcements (
				id BIGSERIAL PRIMARY KEY,
				message_id VARCHAR(64) NOT NULL REFERENCES mess_inbox(id) ON DELETE CASCADE,
				meal_date DATE NOT NULL,
				meal_slot mess_slot NOT NULL,
				vendor mess_vendor,
				announcement_type mess_announcement_type NOT NULL,
				details JSONB NOT NULL,
				ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
				deleted_at TIMESTAMPTZ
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
		adapter = new PostgresMessAnnouncementAdapter(db);
	});

	async function insertInboxMessage(id: string) {
		await db.insert(messInbox).values({
			id,
			sender: "admin@s.whatsapp.net",
			sentAt: new Date("2026-11-20T10:00:00.000Z"),
			messageType: "text",
			textBody: "Announcement notice",
			status: "completed",
		});
	}

	async function insertAnnouncement(params: {
		messageId: string;
		mealDate: string;
		mealSlot: "breakfast" | "lunch" | "dinner";
		vendor?: "cheftalk_regular" | "cheftalk_jain" | "tcb" | null;
		announcementType: "location_split" | "timing_adjustment" | "dish_update" | "meal_swap";
		details: Record<string, any>;
		ingestedAt?: Date;
		deletedAt?: Date | null;
	}) {
		await db.insert(messAnnouncements).values({
			messageId: params.messageId,
			mealDate: params.mealDate,
			mealSlot: params.mealSlot,
			vendor: params.vendor ?? null,
			announcementType: params.announcementType,
			details: params.details,
			ingestedAt: params.ingestedAt ?? new Date(),
			deletedAt: params.deletedAt ?? null,
		});
	}

	describe("getActiveAnnouncementsForDate", () => {
		it("retrieves active announcements for a specific date and maps entities correctly", async () => {
			await insertInboxMessage("msg_ann_1");
			await insertAnnouncement({
				messageId: "msg_ann_1",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				vendor: null,
				announcementType: "location_split",
				details: { hostelBatches: ["2027", "2028"], collegeBatches: ["2029", "2030"] },
			});

			const results = await adapter.getActiveAnnouncementsForDate("2026-11-20");

			expect(results).toHaveLength(1);
			expect(results[0]).toBeInstanceOf(MessAnnouncementEntity);
			expect(results[0].mealDate).toBe("2026-11-20");
			expect(results[0].mealSlot).toBe("lunch");
			expect(results[0].vendor).toBeNull();
			expect(results[0].announcementType).toBe("location_split");
			expect(results[0].sourceMessageId).toBe("msg_ann_1");
			expect(results[0].isActive).toBe(true);
			expect(results[0].deletedAt).toBeNull();
			expect(results[0].details).toEqual({
				hostelBatches: ["2027", "2028"],
				collegeBatches: ["2029", "2030"],
			});
		});

		it("excludes soft-deleted announcements and announcements for other dates", async () => {
			await insertInboxMessage("msg_active");
			await insertInboxMessage("msg_deleted");
			await insertInboxMessage("msg_other_date");

			await insertAnnouncement({
				messageId: "msg_active",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				announcementType: "timing_adjustment",
				details: { opensAt: "12:30", closesAt: "15:00" },
			});

			await insertAnnouncement({
				messageId: "msg_deleted",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				announcementType: "timing_adjustment",
				details: { opensAt: "12:30", closesAt: "15:30" },
				deletedAt: new Date("2026-11-20T11:00:00.000Z"),
			});

			await insertAnnouncement({
				messageId: "msg_other_date",
				mealDate: "2026-11-21",
				mealSlot: "lunch",
				announcementType: "timing_adjustment",
				details: { opensAt: "12:30", closesAt: "14:30" },
			});

			const results = await adapter.getActiveAnnouncementsForDate("2026-11-20");

			expect(results).toHaveLength(1);
			expect(results[0].sourceMessageId).toBe("msg_active");
		});

		it("returns empty array when no active announcements exist for the date", async () => {
			const results = await adapter.getActiveAnnouncementsForDate("2026-12-01");
			expect(results).toEqual([]);
		});
	});

	describe("softDeleteByMessageId", () => {
		it("soft-deletes active announcements by messageId and returns affected row count", async () => {
			await insertInboxMessage("msg_compound");
			await insertInboxMessage("msg_preserve");

			await insertAnnouncement({
				messageId: "msg_compound",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				announcementType: "location_split",
				details: { hostelBatches: ["ALL_BATCHES"], collegeBatches: [] },
			});

			await insertAnnouncement({
				messageId: "msg_compound",
				mealDate: "2026-11-20",
				mealSlot: "lunch",
				announcementType: "timing_adjustment",
				details: { opensAt: "12:30", closesAt: "15:00" },
			});

			await insertAnnouncement({
				messageId: "msg_preserve",
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				announcementType: "timing_adjustment",
				details: { opensAt: "20:00", closesAt: "22:00" },
			});

			const affectedRows = await adapter.softDeleteByMessageId("msg_compound");
			expect(affectedRows).toBe(2);

			const activeAfterDelete = await adapter.getActiveAnnouncementsForDate("2026-11-20");
			expect(activeAfterDelete).toHaveLength(1);
			expect(activeAfterDelete[0].sourceMessageId).toBe("msg_preserve");

			const allForCompound = await adapter.getAnnouncementByMessageId("msg_compound");
			expect(allForCompound).toHaveLength(2);
			expect(allForCompound[0].deletedAt).not.toBeNull();
			expect(allForCompound[0].isActive).toBe(false);
			expect(allForCompound[1].deletedAt).not.toBeNull();
			expect(allForCompound[1].isActive).toBe(false);
		});

		it("returns 0 when target messageId was already soft-deleted", async () => {
			await insertInboxMessage("msg_already_del");
			await insertAnnouncement({
				messageId: "msg_already_del",
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				announcementType: "dish_update",
				details: { changeType: "addition", addedItem: "Gulab Jamun" },
				deletedAt: new Date("2026-11-20T10:00:00.000Z"),
			});

			const affectedRows = await adapter.softDeleteByMessageId("msg_already_del");
			expect(affectedRows).toBe(0);
		});

		it("returns 0 when messageId does not exist", async () => {
			const affectedRows = await adapter.softDeleteByMessageId("non_existent_id");
			expect(affectedRows).toBe(0);
		});
	});

	describe("getAnnouncementByMessageId", () => {
		it("retrieves all announcements for messageId including soft-deleted ones", async () => {
			await insertInboxMessage("msg_lookup");
			await insertAnnouncement({
				messageId: "msg_lookup",
				mealDate: "2026-11-20",
				mealSlot: "dinner",
				vendor: "cheftalk_regular",
				announcementType: "dish_update",
				details: { changeType: "addition", addedItem: "Ice Cream" },
				deletedAt: new Date(),
			});

			const results = await adapter.getAnnouncementByMessageId("msg_lookup");
			expect(results).toHaveLength(1);
			expect(results[0].sourceMessageId).toBe("msg_lookup");
			expect(results[0].vendor).toBe("cheftalk_regular");
			expect(results[0].isActive).toBe(false);
			expect(results[0].deletedAt).toBeInstanceOf(Date);
		});

		it("returns empty array when messageId has no announcements", async () => {
			const results = await adapter.getAnnouncementByMessageId("missing_id");
			expect(results).toEqual([]);
		});
	});
});
