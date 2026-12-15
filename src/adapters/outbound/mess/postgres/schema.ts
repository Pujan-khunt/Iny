/**
 * Drizzle PostgreSQL table definitions for the mess ingestion queue, pipeline audits,
 * planned base meals (with new-message superseding), and operational announcement overlays.
 * Owns all `mess_*` tables and references `prompt_versions` from the prompt-registry adapter.
 */

import { sql } from "drizzle-orm";
import {
	check,
	customType,
	date,
	index,
	integer,
	jsonb,
	numeric,
	pgEnum,
	pgTable,
	text,
	timestamp,
	unique,
	uniqueIndex,
	varchar,
} from "drizzle-orm/pg-core";
import { promptVersions } from "../../prompt-registry/postgres/schema";

const INBOX_STATUSES = ["queued", "processing", "completed", "failed"] as const;
const INBOX_MESSAGE_TYPES = ["text", "media"] as const;
const INGESTION_OUTCOMES = ["accepted", "rejected", "failed"] as const;
const INGESTION_PHASES = ["classify", "extract", "verify", "repair", "gate"] as const;
const CLASSIFICATIONS = ["menu", "announcement", "unsupported"] as const;
const MEAL_SLOTS = ["breakfast", "lunch", "dinner"] as const;
const VENDORS = ["cheftalk_regular", "cheftalk_jain", "tcb"] as const;
const MEAL_STATUSES = ["active", "superseded"] as const;
const ANNOUNCEMENT_TYPES = [
	"location_split",
	"timing_adjustment",
	"dish_update",
	"meal_swap",
] as const;

export const messInboxStatusEnum = pgEnum("mess_inbox_status", INBOX_STATUSES);
export const messInboxMessageTypeEnum = pgEnum("mess_inbox_message_type", INBOX_MESSAGE_TYPES);
export const messIngestionOutcomeEnum = pgEnum("mess_ingestion_outcome", INGESTION_OUTCOMES);
export const messIngestionPhaseEnum = pgEnum("mess_ingestion_phase", INGESTION_PHASES);
export const messClassificationEnum = pgEnum("mess_classification", CLASSIFICATIONS);
export const messSlotEnum = pgEnum("mess_slot", MEAL_SLOTS);
export const messVendorEnum = pgEnum("mess_vendor", VENDORS);
export const messMealStatusEnum = pgEnum("mess_meal_status", MEAL_STATUSES);
export const messAnnouncementTypeEnum = pgEnum("mess_announcement_type", ANNOUNCEMENT_TYPES);

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
const fkInbox = () => messInbox.id;
const tzNow = (name: string) => timestamp(name, { withTimezone: true }).defaultNow().notNull();
const tz = (name: string) => timestamp(name, { withTimezone: true });

export const messInbox = pgTable(
	"mess_inbox",
	{
		id: varchar("id", { length: 64 }).primaryKey(),
		sender: varchar("sender", { length: 128 }).notNull(),
		sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
		receivedAt: tzNow("received_at"),
		processedAt: tz("processed_at"),
		status: messInboxStatusEnum("status").notNull().default("queued"),
		attemptCount: integer("attempt_count").notNull().default(0),
		messageType: messInboxMessageTypeEnum("message_type").notNull(),
		textBody: text("text_body"),
		mediaBuffer: bytea("media_buffer"),
		mediaMimeType: varchar("media_mime_type", { length: 128 }),
	},
	(t) => [
		index("idx_mess_inbox_queue")
			.on(t.sentAt.asc())
			.where(sql`${t.status} = 'queued'`),
		check(
			"chk_mess_inbox_payload",
			sql`(${t.messageType} = 'text' AND ${t.mediaBuffer} IS NULL AND ${t.mediaMimeType} IS NULL) OR (${t.messageType} = 'media' AND ${t.mediaBuffer} IS NOT NULL AND ${t.mediaMimeType} IS NOT NULL)`,
		),
	],
);

export const messAudits = pgTable(
	"mess_audits",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		messageId: varchar("message_id", { length: 64 })
			.notNull()
			.references(fkInbox, { onDelete: "cascade" }),
		outcome: messIngestionOutcomeEnum("outcome").notNull(),
		classification: messClassificationEnum("classification"),
		terminalPhase: messIngestionPhaseEnum("terminal_phase").notNull(),
		inputText: text("input_text"),
		startedAt: tz("started_at").notNull(),
		processedAt: tzNow("processed_at"),
		totalDurationMs: integer("total_duration_ms").notNull(),
		totalCostUsd: numeric("total_cost_usd", { precision: 12, scale: 8 }).notNull(),
		errorMessage: text("error_message"),
	},
	(t) => [
		index("idx_mess_audits_message_id").on(t.messageId),
		index("idx_mess_audits_processed_at").on(t.processedAt.desc()),
	],
);

export const messAuditSteps = pgTable(
	"mess_audit_steps",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		auditId: integer("audit_id")
			.notNull()
			.references(() => messAudits.id, { onDelete: "cascade" }),
		stepNumber: integer("step_number").notNull(),
		stepName: messIngestionPhaseEnum("step_name").notNull(),
		promptVersionId: integer("prompt_version_id")
			.notNull()
			.references(() => promptVersions.id),
		model: varchar("model", { length: 64 }).notNull(),
		startedAt: tz("started_at").notNull(),
		finishedAt: tz("finished_at").notNull(),
		durationMs: integer("duration_ms").generatedAlwaysAs(
			sql`(EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)::integer`,
		),
		cachedPromptTokens: integer("cached_prompt_tokens").notNull().default(0),
		uncachedPromptTokens: integer("uncached_prompt_tokens").notNull().default(0),
		reasoningTokens: integer("reasoning_tokens").notNull().default(0),
		outputTokens: integer("output_tokens").notNull().default(0),
		totalTokens: integer("total_tokens").generatedAlwaysAs(
			sql`cached_prompt_tokens + uncached_prompt_tokens + reasoning_tokens + output_tokens`,
		),
		costUsd: numeric("cost_usd", { precision: 12, scale: 8 }).notNull(),
		finishReason: varchar("finish_reason", { length: 32 }).notNull(),
		responseContent: text("response_content").notNull(),
		reasoningContent: text("reasoning_content"),
	},
	(t) => [
		unique("uq_mess_audit_step").on(t.auditId, t.stepNumber),
		check("chk_step_dates", sql`${t.finishedAt} >= ${t.startedAt}`),
		index("idx_mess_audit_steps_audit_id").on(t.auditId),
		index("idx_mess_audit_steps_prompt_version").on(t.promptVersionId),
	],
);

export const messMeals = pgTable(
	"mess_meals",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		messageId: varchar("message_id", { length: 64 })
			.notNull()
			.references(fkInbox, { onDelete: "cascade" }),
		mealDate: date("meal_date", { mode: "string" }).notNull(),
		mealSlot: messSlotEnum("meal_slot").notNull(),
		vendor: messVendorEnum("vendor").notNull(),
		items: text("items").array().notNull(),
		status: messMealStatusEnum("status").notNull().default("active"),
		ingestedAt: tzNow("ingested_at"),
		supersededAt: tz("superseded_at"),
		supersededBy: varchar("superseded_by", { length: 64 }).references(fkInbox, {
			onDelete: "restrict",
		}),
	},
	(t) => [
		uniqueIndex("uq_mess_meals_active_slot")
			.on(t.mealDate, t.mealSlot, t.vendor)
			.where(sql`${t.status} = 'active'`),
		check("chk_mess_meals_items_non_empty", sql`cardinality(${t.items}) > 0`),
		check(
			"chk_mess_meals_lifecycle",
			sql`(${t.status} = 'active' AND ${t.supersededAt} IS NULL AND ${t.supersededBy} IS NULL) OR (${t.status} = 'superseded' AND ${t.supersededAt} IS NOT NULL AND ${t.supersededBy} IS NOT NULL)`,
		),
		index("idx_mess_meals_message_id").on(t.messageId),
		index("idx_mess_meals_superseded_by")
			.on(t.supersededBy)
			.where(sql`${t.supersededBy} IS NOT NULL`),
		index("idx_mess_meals_active_lookup")
			.on(t.mealDate, t.vendor, t.mealSlot)
			.where(sql`${t.status} = 'active'`),
	],
);

export const messAnnouncements = pgTable(
	"mess_announcements",
	{
		id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
		messageId: varchar("message_id", { length: 64 })
			.notNull()
			.references(fkInbox, { onDelete: "cascade" }),
		mealDate: date("meal_date", { mode: "string" }).notNull(),
		mealSlot: messSlotEnum("meal_slot"),
		vendor: messVendorEnum("vendor"),
		announcementType: messAnnouncementTypeEnum("announcement_type").notNull(),
		details: jsonb("details").notNull(),
		ingestedAt: tzNow("ingested_at"),
	},
	(t) => [
		index("idx_mess_announcements_lookup").on(t.mealDate, t.mealSlot, t.vendor),
		index("idx_mess_announcements_message_id").on(t.messageId),
		check("chk_announcements_details_object", sql`jsonb_typeof(${t.details}) = 'object'`),
	],
);
