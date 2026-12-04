CREATE TYPE "public"."mess_announcement_type" AS ENUM('location_split', 'timing_adjustment', 'dish_update', 'meal_swap');--> statement-breakpoint
CREATE TYPE "public"."mess_classification" AS ENUM('menu', 'announcement', 'unsupported');--> statement-breakpoint
CREATE TYPE "public"."mess_inbox_message_type" AS ENUM('text', 'media');--> statement-breakpoint
CREATE TYPE "public"."mess_inbox_status" AS ENUM('queued', 'processing', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."mess_ingestion_outcome" AS ENUM('accepted', 'rejected', 'failed');--> statement-breakpoint
CREATE TYPE "public"."mess_ingestion_phase" AS ENUM('classify', 'extract', 'verify', 'repair', 'gate');--> statement-breakpoint
CREATE TYPE "public"."mess_meal_status" AS ENUM('active', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."mess_slot" AS ENUM('breakfast', 'lunch', 'dinner');--> statement-breakpoint
CREATE TYPE "public"."mess_vendor" AS ENUM('cheftalk_regular', 'cheftalk_jain', 'tcb');--> statement-breakpoint
CREATE TABLE "users" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "users_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"lid_jid" text NOT NULL,
	"phone_number" text,
	"name" text,
	"default_vendor" "mess_vendor" DEFAULT 'cheftalk_regular' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_lid_jid_unique" UNIQUE("lid_jid")
);
--> statement-breakpoint
CREATE TABLE "dialogue_turns" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" varchar(128) NOT NULL,
	"user_query" text NOT NULL,
	"assistant_response" text NOT NULL,
	"tool_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"reasoning" text[] DEFAULT '{}'::text[] NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	"duration_ms" integer GENERATED ALWAYS AS (ROUND(EXTRACT(EPOCH FROM (completed_at - started_at)) * 1000)::integer) STORED,
	"messages" jsonb NOT NULL,
	CONSTRAINT "chk_dialogue_turns_timing" CHECK ("dialogue_turns"."completed_at" >= "dialogue_turns"."started_at"),
	CONSTRAINT "chk_dialogue_turns_messages" CHECK (jsonb_array_length("dialogue_turns"."messages") >= 2 AND ("dialogue_turns"."messages"->0->>'role') = 'user' AND ("dialogue_turns"."messages"->-1->>'role') = 'assistant' AND ("dialogue_turns"."messages"->-1->'toolCalls') IS NULL)
);
--> statement-breakpoint
CREATE TABLE "whatsapp_auth" (
	"session_id" varchar(128) DEFAULT 'default' NOT NULL,
	"key" varchar(255) NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_auth_session_id_key_pk" PRIMARY KEY("session_id","key")
);
--> statement-breakpoint
CREATE TABLE "prompt_versions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "prompt_versions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"subsystem" varchar(64) NOT NULL,
	"name" varchar(64) NOT NULL,
	"version" integer NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"content" text NOT NULL,
	"changelog" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_prompt_subsystem_name_version" UNIQUE("subsystem","name","version"),
	CONSTRAINT "uq_prompt_subsystem_name_hash" UNIQUE("subsystem","name","sha256"),
	CONSTRAINT "chk_prompt_version_positive" CHECK ("prompt_versions"."version" >= 1),
	CONSTRAINT "chk_prompt_changelog_not_empty" CHECK (array_length("prompt_versions"."changelog", 1) > 0)
);
--> statement-breakpoint
CREATE TABLE "mess_announcements" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mess_announcements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"message_id" varchar(64) NOT NULL,
	"meal_date" date NOT NULL,
	"meal_slot" "mess_slot",
	"vendor" "mess_vendor",
	"announcement_type" "mess_announcement_type" NOT NULL,
	"details" jsonb NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_announcements_details_object" CHECK (jsonb_typeof("mess_announcements"."details") = 'object')
);
--> statement-breakpoint
CREATE TABLE "mess_audit_steps" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mess_audit_steps_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"audit_id" integer NOT NULL,
	"step_number" integer NOT NULL,
	"step_name" "mess_ingestion_phase" NOT NULL,
	"prompt_version_id" integer NOT NULL,
	"model" varchar(64) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	"duration_ms" integer GENERATED ALWAYS AS ((EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000)::integer) STORED,
	"cached_prompt_tokens" integer DEFAULT 0 NOT NULL,
	"uncached_prompt_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"total_tokens" integer GENERATED ALWAYS AS (cached_prompt_tokens + uncached_prompt_tokens + reasoning_tokens + output_tokens) STORED,
	"cost_usd" numeric(12, 8) NOT NULL,
	"finish_reason" varchar(32) NOT NULL,
	"response_content" text NOT NULL,
	"reasoning_content" text,
	CONSTRAINT "uq_mess_audit_step" UNIQUE("audit_id","step_number"),
	CONSTRAINT "chk_step_dates" CHECK ("mess_audit_steps"."finished_at" >= "mess_audit_steps"."started_at")
);
--> statement-breakpoint
CREATE TABLE "mess_audits" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mess_audits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"message_id" varchar(64) NOT NULL,
	"outcome" "mess_ingestion_outcome" NOT NULL,
	"classification" "mess_classification",
	"terminal_phase" "mess_ingestion_phase" NOT NULL,
	"input_text" text,
	"started_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"total_duration_ms" integer NOT NULL,
	"total_cost_usd" numeric(12, 8) NOT NULL,
	"error_message" text
);
--> statement-breakpoint
CREATE TABLE "mess_inbox" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"sender" varchar(128) NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"status" "mess_inbox_status" DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"message_type" "mess_inbox_message_type" NOT NULL,
	"text_body" text,
	"media_buffer" "bytea",
	"media_mime_type" varchar(128),
	CONSTRAINT "chk_mess_inbox_payload" CHECK (("mess_inbox"."message_type" = 'text' AND "mess_inbox"."media_buffer" IS NULL AND "mess_inbox"."media_mime_type" IS NULL) OR ("mess_inbox"."message_type" = 'media' AND "mess_inbox"."media_buffer" IS NOT NULL AND "mess_inbox"."media_mime_type" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "mess_meals" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mess_meals_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"message_id" varchar(64) NOT NULL,
	"meal_date" date NOT NULL,
	"meal_slot" "mess_slot" NOT NULL,
	"vendor" "mess_vendor" NOT NULL,
	"items" text[] NOT NULL,
	"status" "mess_meal_status" DEFAULT 'active' NOT NULL,
	"ingested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"superseded_at" timestamp with time zone,
	"superseded_by" varchar(64),
	CONSTRAINT "chk_mess_meals_items_non_empty" CHECK (cardinality("mess_meals"."items") > 0),
	CONSTRAINT "chk_mess_meals_lifecycle" CHECK (("mess_meals"."status" = 'active' AND "mess_meals"."superseded_at" IS NULL AND "mess_meals"."superseded_by" IS NULL) OR ("mess_meals"."status" = 'superseded' AND "mess_meals"."superseded_at" IS NOT NULL AND "mess_meals"."superseded_by" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "mess_announcements" ADD CONSTRAINT "mess_announcements_message_id_mess_inbox_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."mess_inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_audit_steps" ADD CONSTRAINT "mess_audit_steps_audit_id_mess_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."mess_audits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_audit_steps" ADD CONSTRAINT "mess_audit_steps_prompt_version_id_prompt_versions_id_fk" FOREIGN KEY ("prompt_version_id") REFERENCES "public"."prompt_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_audits" ADD CONSTRAINT "mess_audits_message_id_mess_inbox_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."mess_inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_meals" ADD CONSTRAINT "mess_meals_message_id_mess_inbox_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."mess_inbox"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mess_meals" ADD CONSTRAINT "mess_meals_superseded_by_mess_inbox_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."mess_inbox"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_dialogue_turns_user_completed" ON "dialogue_turns" USING btree ("user_id","completed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_prompt_versions_lookup" ON "prompt_versions" USING btree ("subsystem","name","version" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_mess_announcements_lookup" ON "mess_announcements" USING btree ("meal_date","meal_slot","vendor");--> statement-breakpoint
CREATE INDEX "idx_mess_announcements_message_id" ON "mess_announcements" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "idx_mess_audit_steps_audit_id" ON "mess_audit_steps" USING btree ("audit_id");--> statement-breakpoint
CREATE INDEX "idx_mess_audit_steps_prompt_version" ON "mess_audit_steps" USING btree ("prompt_version_id");--> statement-breakpoint
CREATE INDEX "idx_mess_audits_message_id" ON "mess_audits" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "idx_mess_audits_processed_at" ON "mess_audits" USING btree ("processed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_mess_inbox_queue" ON "mess_inbox" USING btree ("sent_at") WHERE "mess_inbox"."status" = 'queued';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_mess_meals_active_slot" ON "mess_meals" USING btree ("meal_date","meal_slot","vendor") WHERE "mess_meals"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_mess_meals_message_id" ON "mess_meals" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "idx_mess_meals_superseded_by" ON "mess_meals" USING btree ("superseded_by") WHERE "mess_meals"."superseded_by" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_mess_meals_active_lookup" ON "mess_meals" USING btree ("meal_date","vendor","meal_slot") WHERE "mess_meals"."status" = 'active';