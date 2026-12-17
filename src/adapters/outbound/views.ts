/**
 * Drizzle PostgreSQL views under the dedicated `views` schema for human-readable
 * inspection in Drizzle Studio and Drizzle Gateway.
 * Contains read-only presentation lenses over normalized `public` tables; no runtime
 * application code depends on these views.
 */

import { sql } from "drizzle-orm";
import { date, integer, pgSchema, text, varchar } from "drizzle-orm/pg-core";
import { bytea } from "./mess/postgres/schema";

export const viewsSchema = pgSchema("views");

function istTimestamp(column: string): string {
	return `to_char(${column} AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM')`;
}

function istDate(column: string): string {
	return `(${column} AT TIME ZONE 'Asia/Kolkata')::date`;
}

function formatDuration(msColumn: string): string {
	const roundedSeconds = `ROUND((${msColumn}) / 1000.0, 1)`;
	return `CASE
		WHEN ${roundedSeconds} >= 60 THEN
			FLOOR(${roundedSeconds} / 60)::integer::text || 'm ' ||
			to_char(${roundedSeconds} - FLOOR(${roundedSeconds} / 60) * 60, 'FM90.0') || 's'
		ELSE
			to_char(${roundedSeconds}, 'FM90.0') || 's'
	END`;
}

function formatInr(usdColumn: string): string {
	return `'₹' || to_char((${usdColumn}) * 100, 'FM999,990.00')`;
}

function formatVendor(column: string, nullLabel?: string): string {
	const nullBranch = nullLabel ? `\n\t\tWHEN ${column} IS NULL THEN '${nullLabel}'` : "";
	return `CASE${nullBranch}
		WHEN ${column} = 'cheftalk_regular' THEN 'ChefTalk Regular'
		WHEN ${column} = 'cheftalk_jain' THEN 'ChefTalk Jain'
		WHEN ${column} = 'tcb' THEN 'TCB'
		ELSE initcap(replace(${column}::text, '_', ' '))
	END`;
}

function formatBatchArray(detailsColumn: string, key: string, label: string): string {
	return `CASE
		WHEN jsonb_typeof(${detailsColumn}->'${key}') = 'array'
			AND jsonb_array_length(${detailsColumn}->'${key}') > 0 THEN
			'${label}: ' || (
				SELECT string_agg(
					CASE val
						WHEN 'ALL_BATCHES' THEN 'All batches'
						WHEN 'ALL_OTHER_BATCHES' THEN 'All other batches'
						ELSE val
					END,
					', '
				)
				FROM jsonb_array_elements_text(${detailsColumn}->'${key}') AS val
			)
	END`;
}

export const activeMealsView = viewsSchema
	.view("Active Meals", {
		mealDate: text("Meal Date").notNull(),
		vendor: text("Vendor").notNull(),
		mealSlot: text("Meal Slot").notNull(),
		menu: text("Menu").notNull(),
		ingestedAt: text("Ingested At").notNull(),
		messageId: varchar("Message ID", { length: 64 }).notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	to_char(meal_date, 'FMDDth Mon, YYYY (Dy)') AS "Meal Date",
	${formatVendor("vendor")} AS "Vendor",
	initcap(meal_slot::text) AS "Meal Slot",
	array_to_string(items, E'\\n') AS "Menu",
	${istTimestamp("ingested_at")} AS "Ingested At",
	message_id AS "Message ID",
	meal_date AS "Filter Date"
FROM public.mess_meals
WHERE status = 'active'
ORDER BY
	meal_date DESC,
	vendor ASC,
	CASE meal_slot
		WHEN 'breakfast' THEN 1
		WHEN 'lunch' THEN 2
		WHEN 'dinner' THEN 3
	END ASC
		`),
	);

export const messAnnouncementsView = viewsSchema
	.view("Mess Announcements", {
		mealDate: text("Meal Date").notNull(),
		vendor: text("Vendor").notNull(),
		mealSlot: text("Meal Slot").notNull(),
		type: text("Type").notNull(),
		details: text("Details"),
		sourceMessage: text("Source Message").notNull(),
		ingestedAt: text("Ingested At").notNull(),
		messageId: varchar("Message ID", { length: 64 }).notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	to_char(a.meal_date, 'FMDDth Mon, YYYY (Dy)') AS "Meal Date",
	${formatVendor("a.vendor", "All Vendors")} AS "Vendor",
	COALESCE(initcap(a.meal_slot::text), 'All Meals') AS "Meal Slot",
	CASE a.announcement_type
		WHEN 'location_split' THEN 'Location Split'
		WHEN 'timing_adjustment' THEN 'Timing Adjustment'
		WHEN 'dish_update' THEN 'Dish Update'
		WHEN 'meal_swap' THEN 'Meal Swap'
		ELSE initcap(replace(a.announcement_type::text, '_', ' '))
	END AS "Type",
	CASE a.announcement_type
		WHEN 'meal_swap' THEN concat_ws(
			' — ',
			CASE
				WHEN NULLIF(a.details->>'swappedWithDate', '') IS NOT NULL THEN
					'Swapped with ' ||
					to_char(NULLIF(a.details->>'swappedWithDate', '')::date, 'FMDDth Mon, YYYY (Dy)') ||
					COALESCE(' ' || initcap(NULLIF(a.details->>'swappedWithSlot', '')), '')
			END,
			NULLIF(a.details->>'reason', '')
		)
		WHEN 'dish_update' THEN CASE a.details->>'changeType'
			WHEN 'replacement' THEN concat_ws(' replacing ', a.details->>'newItem', NULLIF(a.details->>'originalItem', ''))
			WHEN 'addition' THEN 'Added: ' || COALESCE(a.details->>'addedItem', '')
			WHEN 'cancellation' THEN 'Cancelled: ' || COALESCE(a.details->>'cancelledItem', '')
			WHEN 'full_replacement' THEN 'Menu replaced with: ' || COALESCE(
				CASE
					WHEN jsonb_typeof(a.details->'items') = 'array' THEN (
						SELECT string_agg(val, ', ')
						FROM jsonb_array_elements_text(a.details->'items') AS val
					)
				END,
				''
			)
			ELSE a.details::text
		END
		WHEN 'timing_adjustment' THEN concat_ws(
			' — ',
			NULLIF(
				concat_ws(
					', ',
					CASE
						WHEN NULLIF(a.details->>'opensAt', '') IS NOT NULL
						THEN 'Opens at ' || to_char((a.details->>'opensAt')::time, 'FMHH12:MI AM')
					END,
					CASE
						WHEN NULLIF(a.details->>'closesAt', '') IS NOT NULL
						THEN 'Closes at ' || to_char((a.details->>'closesAt')::time, 'FMHH12:MI AM')
					END
				),
				''
			),
			NULLIF(a.details->>'reason', '')
		)
		WHEN 'location_split' THEN concat_ws(
			E'\\n',
			${formatBatchArray("a.details", "collegeBatches", "College")},
			${formatBatchArray("a.details", "hostelBatches", "Hostel")},
			CASE
				WHEN NULLIF(a.details->>'note', '') IS NOT NULL
				THEN 'Note: ' || (a.details->>'note')
			END
		)
	END AS "Details",
	COALESCE(i.text_body, '[Media]') AS "Source Message",
	${istTimestamp("a.ingested_at")} AS "Ingested At",
	a.message_id AS "Message ID",
	a.meal_date AS "Filter Date"
FROM public.mess_announcements a
JOIN public.mess_inbox i
	ON i.id = a.message_id
ORDER BY
	a.meal_date DESC,
	CASE a.meal_slot
		WHEN 'breakfast' THEN 1
		WHEN 'lunch' THEN 2
		WHEN 'dinner' THEN 3
		ELSE 4
	END ASC,
	a.ingested_at DESC
		`),
	);

export const messInboxView = viewsSchema
	.view("Mess Inbox", {
		sentAt: text("Sent At").notNull(),
		status: text("Status").notNull(),
		outcome: text("Outcome"),
		messageCaption: text("Message / Caption"),
		media: bytea("Media"),
		processedAt: text("Processed At"),
		attempts: integer("Attempts").notNull(),
		messageId: varchar("Message ID", { length: 64 }).notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	${istTimestamp("i.sent_at")} AS "Sent At",
	initcap(i.status::text) AS "Status",
	CASE
		WHEN a.outcome IS NULL THEN NULL
		WHEN a.classification IS NOT NULL THEN initcap(a.outcome::text) || ' — ' || initcap(a.classification::text)
		ELSE initcap(a.outcome::text)
	END AS "Outcome",
	i.text_body AS "Message / Caption",
	i.media_buffer AS "Media",
	${istTimestamp("i.processed_at")} AS "Processed At",
	i.attempt_count AS "Attempts",
	i.id AS "Message ID",
	${istDate("i.sent_at")} AS "Filter Date"
FROM public.mess_inbox i
LEFT JOIN LATERAL (
	SELECT outcome, classification
	FROM public.mess_audits
	WHERE message_id = i.id
	ORDER BY processed_at DESC, id DESC
	LIMIT 1
) a ON true
ORDER BY i.sent_at DESC
		`),
	);

export const messAuditsView = viewsSchema
	.view("Mess Audits", {
		processedAt: text("Processed At").notNull(),
		outcome: text("Outcome").notNull(),
		pipeline: text("Pipeline"),
		input: text("Input"),
		duration: text("Duration").notNull(),
		tokens: text("Tokens").notNull(),
		costInr: text("Cost (INR)").notNull(),
		auditId: integer("Audit ID").notNull(),
		messageId: varchar("Message ID", { length: 64 }).notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	${istTimestamp("a.processed_at")} AS "Processed At",
	CASE
		WHEN a.classification IS NOT NULL THEN initcap(a.outcome::text) || ' — ' || initcap(a.classification::text)
		ELSE initcap(a.outcome::text)
	END || COALESCE(' (' || NULLIF(a.error_message, '') || ')', '') AS "Outcome",
	string_agg(initcap(s.step_name::text), ' → ' ORDER BY s.step_number) AS "Pipeline",
	a.input_text AS "Input",
	${formatDuration("a.total_duration_ms")} AS "Duration",
	to_char(COALESCE(SUM(s.total_tokens), 0), 'FM999,999,999') AS "Tokens",
	${formatInr("a.total_cost_usd")} AS "Cost (INR)",
	a.id AS "Audit ID",
	a.message_id AS "Message ID",
	${istDate("a.processed_at")} AS "Filter Date"
FROM public.mess_audits a
LEFT JOIN public.mess_audit_steps s
	ON s.audit_id = a.id
GROUP BY a.id
ORDER BY a.processed_at DESC, a.id DESC
		`),
	);

export const messAuditStepsView = viewsSchema
	.view("Mess Audit Steps", {
		finishedAt: text("Finished At").notNull(),
		step: text("Step").notNull(),
		duration: text("Duration"),
		tokens: text("Tokens").notNull(),
		costInr: text("Cost (INR)").notNull(),
		response: text("Response").notNull(),
		reasoning: text("Reasoning"),
		auditId: integer("Audit ID").notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	${istTimestamp("s.finished_at")} AS "Finished At",
	s.step_number::text || '. ' || initcap(s.step_name::text) ||
		CASE WHEN s.finish_reason <> 'stop' THEN ' [' || s.finish_reason || ']' ELSE '' END AS "Step",
	${formatDuration("s.duration_ms")} AS "Duration",
	'input: ' || to_char(s.uncached_prompt_tokens, 'FM999,999,999') || E'\\n' ||
		'cached: ' || to_char(s.cached_prompt_tokens, 'FM999,999,999') || E'\\n' ||
		'think: ' || to_char(s.reasoning_tokens, 'FM999,999,999') || E'\\n' ||
		'out: ' || to_char(s.output_tokens, 'FM999,999,999') AS "Tokens",
	${formatInr("s.cost_usd")} AS "Cost (INR)",
	s.response_content AS "Response",
	s.reasoning_content AS "Reasoning",
	s.audit_id AS "Audit ID",
	${istDate("s.finished_at")} AS "Filter Date"
FROM public.mess_audit_steps s
ORDER BY s.audit_id DESC, s.step_number ASC
		`),
	);

export const dialogueTurnsView = viewsSchema
	.view("Dialogue Turns", {
		completedAt: text("Completed At").notNull(),
		user: text("User").notNull(),
		query: text("Query").notNull(),
		response: text("Response").notNull(),
		tools: text("Tools"),
		reasoning: text("Reasoning"),
		duration: text("Duration"),
		turnId: integer("Turn ID").notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	${istTimestamp("d.completed_at")} AS "Completed At",
	COALESCE(u.name, u.phone_number, 'User #' || d.user_id::text) AS "User",
	d.user_query AS "Query",
	d.assistant_response AS "Response",
	NULLIF(array_to_string(d.tool_names, E'\\n'), '') AS "Tools",
	NULLIF(array_to_string(d.reasoning, E'\\n\\n---\\n\\n'), '') AS "Reasoning",
	${formatDuration("d.duration_ms")} AS "Duration",
	d.id AS "Turn ID",
	${istDate("d.completed_at")} AS "Filter Date"
FROM public.dialogue_turns d
LEFT JOIN public.users u
	ON u.id = d.user_id
ORDER BY d.completed_at DESC
		`),
	);

export const activePromptsView = viewsSchema
	.view("Active Prompts", {
		subsystem: text("Subsystem").notNull(),
		prompt: text("Prompt").notNull(),
		version: text("Version").notNull(),
		changelog: text("Changelog").notNull(),
		content: text("Content").notNull(),
		updatedAt: text("Updated At").notNull(),
		promptId: integer("Prompt ID").notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT DISTINCT ON (p.subsystem, p.name)
	initcap(replace(p.subsystem, '_', ' ')) AS "Subsystem",
	initcap(replace(p.name, '_', ' ')) AS "Prompt",
	'v' || p.version::text AS "Version",
	E'• ' || array_to_string(p.changelog, E'\\n• ') AS "Changelog",
	p.content AS "Content",
	${istTimestamp("p.created_at")} AS "Updated At",
	p.id AS "Prompt ID",
	${istDate("p.created_at")} AS "Filter Date"
FROM public.prompt_versions p
ORDER BY p.subsystem ASC, p.name ASC, p.version DESC
		`),
	);

export const usersView = viewsSchema
	.view("Users", {
		name: text("Name"),
		phone: text("Phone"),
		defaultVendor: text("Default Vendor").notNull(),
		turns: integer("Turns").notNull(),
		lastActive: text("Last Active"),
		joinedAt: text("Joined At").notNull(),
		userId: integer("User ID").notNull(),
		lidJid: text("LID JID").notNull(),
		filterDate: date("Filter Date", { mode: "string" }).notNull(),
	})
	.as(
		sql.raw(`
SELECT
	u.name AS "Name",
	CASE
		WHEN u.phone_number ~ '^91[0-9]{10}$' THEN
			'+91 ' || substr(u.phone_number, 3, 5) || ' ' || substr(u.phone_number, 8, 5)
		ELSE u.phone_number
	END AS "Phone",
	${formatVendor("u.default_vendor")} AS "Default Vendor",
	COUNT(d.id)::integer AS "Turns",
	${istTimestamp("MAX(d.completed_at)")} AS "Last Active",
	${istTimestamp("u.created_at")} AS "Joined At",
	u.id AS "User ID",
	u.lid_jid AS "LID JID",
	${istDate("u.created_at")} AS "Filter Date"
FROM public.users u
LEFT JOIN public.dialogue_turns d
	ON d.user_id = u.id
GROUP BY u.id
ORDER BY COALESCE(MAX(d.completed_at), u.created_at) DESC
		`),
	);
