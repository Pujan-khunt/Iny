import { sql } from "drizzle-orm";
import {
	bigint,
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

const inboxStatuses = ["queued", "processing", "completed", "failed", "deleted"] as const;
const phaseList = ["classify", "extract", "verify", "repair", "gate"] as const;
const vendors = ["cheftalk_regular", "cheftalk_jain", "tcb"] as const;
const slots = ["breakfast", "lunch", "dinner"] as const;
const mealStatuses = ["active", "superseded", "deleted"] as const;
const outcomes = ["accepted", "rejected", "failed"] as const;
const classList = ["menu", "announcement", "unsupported"] as const;
const annTypes = ["location_split", "timing_adjustment", "dish_update", "meal_swap"] as const;

export const messInboxStatusEnum = pgEnum("mess_inbox_status", inboxStatuses);
export const messInboxMessageTypeEnum = pgEnum("mess_inbox_message_type", ["text", "media"]);
export const messIngestionOutcomeEnum = pgEnum("mess_ingestion_outcome", outcomes);
export const messIngestionPhaseEnum = pgEnum("mess_ingestion_phase", phaseList);
export const messClassificationEnum = pgEnum("mess_classification", classList);
export const messSlotEnum = pgEnum("mess_slot", slots);
export const mealSlotEnum = messSlotEnum;
export const messVendorEnum = pgEnum("mess_vendor", vendors);
export const vendorEnum = messVendorEnum;
export const messMealStatusEnum = pgEnum("mess_meal_status", mealStatuses);
export const messAnnouncementTypeEnum = pgEnum("mess_announcement_type", annTypes);

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
const fkInbox = () => messInbox.id;
const numId = (name = "id") => bigint(name, { mode: "number" });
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
		editedAt: tz("edited_at"),
		deletedAt: tz("deleted_at"),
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
		id: numId().primaryKey().generatedAlwaysAsIdentity(),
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
		createdAt: tzNow("created_at"),
	},
	(t) => [
		unique("uq_prompt_subsystem_name_version").on(t.subsystem, t.name, t.version),
		unique("uq_prompt_subsystem_name_hash").on(t.subsystem, t.name, t.sha256),
		check("chk_prompt_version_positive", sql`${t.version} >= 1`),
		check("chk_prompt_changelog_not_empty", sql`array_length(${t.changelog}, 1) > 0`),
		index("idx_prompt_versions_lookup").on(t.subsystem, t.name, t.version.desc()),
	],
);

export const messAuditSteps = pgTable(
	"mess_audit_steps",
	{
		id: numId().primaryKey().generatedAlwaysAsIdentity(),
		auditId: numId("audit_id")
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
		id: numId().primaryKey().generatedAlwaysAsIdentity(),
		messageId: varchar("message_id", { length: 64 })
			.notNull()
			.references(fkInbox, { onDelete: "cascade" }),
		mealDate: date("meal_date", { mode: "string" }).notNull(),
		mealSlot: messSlotEnum("meal_slot").notNull(),
		vendor: messVendorEnum("vendor").notNull(),
		items: text("items").array().notNull(),
		status: messMealStatusEnum("status").notNull().default("active"),
		ingestedAt: tzNow("ingested_at"),
		retiredAt: tz("retired_at"),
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
			sql`(${t.status} = 'active' AND ${t.retiredAt} IS NULL AND ${t.supersededBy} IS NULL) OR (${t.status} = 'deleted' AND ${t.retiredAt} IS NOT NULL AND ${t.supersededBy} IS NULL) OR (${t.status} = 'superseded' AND ${t.retiredAt} IS NOT NULL AND ${t.supersededBy} IS NOT NULL)`,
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
		id: numId().primaryKey().generatedAlwaysAsIdentity(),
		messageId: varchar("message_id", { length: 64 })
			.notNull()
			.references(fkInbox, { onDelete: "cascade" }),
		mealDate: date("meal_date", { mode: "string" }).notNull(),
		mealSlot: messSlotEnum("meal_slot").notNull(),
		vendor: messVendorEnum("vendor"),
		announcementType: messAnnouncementTypeEnum("announcement_type").notNull(),
		details: jsonb("details").notNull(),
		ingestedAt: tzNow("ingested_at"),
		deletedAt: tz("deleted_at"),
	},
	(t) => [
		index("idx_mess_announcements_active_lookup")
			.on(t.mealDate, t.mealSlot, t.vendor)
			.where(sql`${t.deletedAt} IS NULL`),
		index("idx_mess_announcements_message_id").on(t.messageId),
		check(
			"chk_announcements_dates",
			sql`${t.deletedAt} IS NULL OR ${t.deletedAt} >= ${t.ingestedAt}`,
		),
		check("chk_announcements_details_object", sql`jsonb_typeof(${t.details}) = 'object'`),
	],
);
