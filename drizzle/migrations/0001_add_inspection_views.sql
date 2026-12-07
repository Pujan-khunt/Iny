CREATE SCHEMA "views";
--> statement-breakpoint
CREATE VIEW "views"."Active Meals" AS (
SELECT
	to_char(meal_date, 'FMDDth Mon, YYYY (Dy)') AS "Meal Date",
	CASE
		WHEN vendor = 'cheftalk_regular' THEN 'ChefTalk Regular'
		WHEN vendor = 'cheftalk_jain' THEN 'ChefTalk Jain'
		WHEN vendor = 'tcb' THEN 'TCB'
		ELSE initcap(replace(vendor::text, '_', ' '))
	END AS "Vendor",
	initcap(meal_slot::text) AS "Meal Slot",
	array_to_string(items, E'\n') AS "Menu",
	to_char(ingested_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Ingested At",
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
		);--> statement-breakpoint
CREATE VIEW "views"."Active Prompts" AS (
SELECT DISTINCT ON (p.subsystem, p.name)
	initcap(replace(p.subsystem, '_', ' ')) AS "Subsystem",
	initcap(replace(p.name, '_', ' ')) AS "Prompt",
	'v' || p.version::text AS "Version",
	E'• ' || array_to_string(p.changelog, E'\n• ') AS "Changelog",
	p.content AS "Content",
	to_char(p.created_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Updated At",
	p.id AS "Prompt ID",
	(p.created_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.prompt_versions p
ORDER BY p.subsystem ASC, p.name ASC, p.version DESC
		);--> statement-breakpoint
CREATE VIEW "views"."Dialogue Turns" AS (
SELECT
	to_char(d.completed_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Completed At",
	COALESCE(u.name, u.phone_number, 'User #' || d.user_id) AS "User",
	d.user_query AS "Query",
	d.assistant_response AS "Response",
	NULLIF(array_to_string(d.tool_names, E'\n'), '') AS "Tools",
	NULLIF(array_to_string(d.reasoning, E'\n\n---\n\n'), '') AS "Reasoning",
	CASE
		WHEN ROUND((d.duration_ms) / 1000.0, 1) >= 60 THEN
			FLOOR(ROUND((d.duration_ms) / 1000.0, 1) / 60)::integer::text || 'm ' ||
			to_char(ROUND((d.duration_ms) / 1000.0, 1) - FLOOR(ROUND((d.duration_ms) / 1000.0, 1) / 60) * 60, 'FM90.0') || 's'
		ELSE
			to_char(ROUND((d.duration_ms) / 1000.0, 1), 'FM90.0') || 's'
	END AS "Duration",
	d.id AS "Turn ID",
	(d.completed_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.dialogue_turns d
LEFT JOIN public.users u
	ON u.id::text = d.user_id
ORDER BY d.completed_at DESC
		);--> statement-breakpoint
CREATE VIEW "views"."Mess Announcements" AS (
SELECT
	to_char(a.meal_date, 'FMDDth Mon, YYYY (Dy)') AS "Meal Date",
	CASE
		WHEN a.vendor IS NULL THEN 'All Vendors'
		WHEN a.vendor = 'cheftalk_regular' THEN 'ChefTalk Regular'
		WHEN a.vendor = 'cheftalk_jain' THEN 'ChefTalk Jain'
		WHEN a.vendor = 'tcb' THEN 'TCB'
		ELSE initcap(replace(a.vendor::text, '_', ' '))
	END AS "Vendor",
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
			WHEN 'addition' THEN 'Added: ' || COALESCE(a.details->>'newItem', '')
			WHEN 'cancellation' THEN 'Cancelled: ' || COALESCE(a.details->>'originalItem', '')
			WHEN 'full_replacement' THEN 'Menu replaced with ' || COALESCE(a.details->>'newItem', '')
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
			E'\n',
			CASE
		WHEN jsonb_typeof(a.details->'collegeBatches') = 'array'
			AND jsonb_array_length(a.details->'collegeBatches') > 0 THEN
			'College: ' || (
				SELECT string_agg(
					CASE val
						WHEN 'ALL_BATCHES' THEN 'All batches'
						WHEN 'ALL_OTHER_BATCHES' THEN 'All other batches'
						ELSE val
					END,
					', '
				)
				FROM jsonb_array_elements_text(a.details->'collegeBatches') AS val
			)
	END,
			CASE
		WHEN jsonb_typeof(a.details->'hostelBatches') = 'array'
			AND jsonb_array_length(a.details->'hostelBatches') > 0 THEN
			'Hostel: ' || (
				SELECT string_agg(
					CASE val
						WHEN 'ALL_BATCHES' THEN 'All batches'
						WHEN 'ALL_OTHER_BATCHES' THEN 'All other batches'
						ELSE val
					END,
					', '
				)
				FROM jsonb_array_elements_text(a.details->'hostelBatches') AS val
			)
	END,
			CASE
				WHEN NULLIF(a.details->>'note', '') IS NOT NULL
				THEN 'Note: ' || (a.details->>'note')
			END
		)
	END AS "Details",
	COALESCE(i.text_body, '[Media]') AS "Source Message",
	to_char(a.ingested_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Ingested At",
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
		);--> statement-breakpoint
CREATE VIEW "views"."Mess Audit Steps" AS (
SELECT
	to_char(s.finished_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Finished At",
	s.step_number::text || '. ' || initcap(s.step_name::text) ||
		CASE WHEN s.finish_reason <> 'stop' THEN ' [' || s.finish_reason || ']' ELSE '' END AS "Step",
	CASE
		WHEN ROUND((s.duration_ms) / 1000.0, 1) >= 60 THEN
			FLOOR(ROUND((s.duration_ms) / 1000.0, 1) / 60)::integer::text || 'm ' ||
			to_char(ROUND((s.duration_ms) / 1000.0, 1) - FLOOR(ROUND((s.duration_ms) / 1000.0, 1) / 60) * 60, 'FM90.0') || 's'
		ELSE
			to_char(ROUND((s.duration_ms) / 1000.0, 1), 'FM90.0') || 's'
	END AS "Duration",
	'input: ' || to_char(s.uncached_prompt_tokens, 'FM999,999,999') || E'\n' ||
		'cached: ' || to_char(s.cached_prompt_tokens, 'FM999,999,999') || E'\n' ||
		'think: ' || to_char(s.reasoning_tokens, 'FM999,999,999') || E'\n' ||
		'out: ' || to_char(s.output_tokens, 'FM999,999,999') AS "Tokens",
	'₹' || to_char((s.cost_usd) * 100, 'FM999,990.00') AS "Cost (INR)",
	s.response_content AS "Response",
	s.reasoning_content AS "Reasoning",
	s.audit_id AS "Audit ID",
	(s.finished_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.mess_audit_steps s
ORDER BY s.audit_id DESC, s.step_number ASC
		);--> statement-breakpoint
CREATE VIEW "views"."Mess Audits" AS (
SELECT
	to_char(a.processed_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Processed At",
	CASE
		WHEN a.classification IS NOT NULL THEN initcap(a.outcome::text) || ' — ' || initcap(a.classification::text)
		ELSE initcap(a.outcome::text)
	END || COALESCE(' (' || NULLIF(a.error_message, '') || ')', '') AS "Outcome",
	string_agg(initcap(s.step_name::text), ' → ' ORDER BY s.step_number) AS "Pipeline",
	a.input_text AS "Input",
	CASE
		WHEN ROUND((a.total_duration_ms) / 1000.0, 1) >= 60 THEN
			FLOOR(ROUND((a.total_duration_ms) / 1000.0, 1) / 60)::integer::text || 'm ' ||
			to_char(ROUND((a.total_duration_ms) / 1000.0, 1) - FLOOR(ROUND((a.total_duration_ms) / 1000.0, 1) / 60) * 60, 'FM90.0') || 's'
		ELSE
			to_char(ROUND((a.total_duration_ms) / 1000.0, 1), 'FM90.0') || 's'
	END AS "Duration",
	to_char(COALESCE(SUM(s.total_tokens), 0), 'FM999,999,999') AS "Tokens",
	'₹' || to_char((a.total_cost_usd) * 100, 'FM999,990.00') AS "Cost (INR)",
	a.id AS "Audit ID",
	a.message_id AS "Message ID",
	(a.processed_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.mess_audits a
LEFT JOIN public.mess_audit_steps s
	ON s.audit_id = a.id
GROUP BY a.id
ORDER BY a.processed_at DESC, a.id DESC
		);--> statement-breakpoint
CREATE VIEW "views"."Mess Inbox" AS (
SELECT
	to_char(i.sent_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Sent At",
	initcap(i.status::text) AS "Status",
	CASE
		WHEN a.outcome IS NULL THEN NULL
		WHEN a.classification IS NOT NULL THEN initcap(a.outcome::text) || ' — ' || initcap(a.classification::text)
		ELSE initcap(a.outcome::text)
	END AS "Outcome",
	i.text_body AS "Message / Caption",
	i.media_buffer AS "Media",
	to_char(i.processed_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Processed At",
	i.attempt_count AS "Attempts",
	i.id AS "Message ID",
	(i.sent_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.mess_inbox i
LEFT JOIN LATERAL (
	SELECT outcome, classification
	FROM public.mess_audits
	WHERE message_id = i.id
	ORDER BY processed_at DESC, id DESC
	LIMIT 1
) a ON true
ORDER BY i.sent_at DESC
		);--> statement-breakpoint
CREATE VIEW "views"."Users" AS (
SELECT
	u.name AS "Name",
	CASE
		WHEN u.phone_number ~ '^91[0-9]{10}$' THEN
			'+91 ' || substr(u.phone_number, 3, 5) || ' ' || substr(u.phone_number, 8, 5)
		ELSE u.phone_number
	END AS "Phone",
	CASE
		WHEN u.default_vendor = 'cheftalk_regular' THEN 'ChefTalk Regular'
		WHEN u.default_vendor = 'cheftalk_jain' THEN 'ChefTalk Jain'
		WHEN u.default_vendor = 'tcb' THEN 'TCB'
		ELSE initcap(replace(u.default_vendor::text, '_', ' '))
	END AS "Default Vendor",
	COUNT(d.id)::integer AS "Turns",
	to_char(MAX(d.completed_at) AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Last Active",
	to_char(u.created_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Joined At",
	u.id AS "User ID",
	u.lid_jid AS "LID JID",
	(u.created_at AT TIME ZONE 'Asia/Kolkata')::date AS "Filter Date"
FROM public.users u
LEFT JOIN public.dialogue_turns d
	ON d.user_id = u.id::text
GROUP BY u.id
ORDER BY COALESCE(MAX(d.completed_at), u.created_at) DESC
		);