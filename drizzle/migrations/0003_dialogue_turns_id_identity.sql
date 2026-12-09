DROP VIEW "views"."Dialogue Turns";--> statement-breakpoint
DROP VIEW "views"."Users";--> statement-breakpoint
ALTER TABLE "dialogue_turns" ADD COLUMN "id_new" integer GENERATED ALWAYS AS IDENTITY (sequence name "dialogue_turns_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "dialogue_turns" DROP CONSTRAINT "dialogue_turns_pkey";--> statement-breakpoint
ALTER TABLE "dialogue_turns" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "dialogue_turns" RENAME COLUMN "id_new" TO "id";--> statement-breakpoint
ALTER TABLE "dialogue_turns" ADD PRIMARY KEY ("id");--> statement-breakpoint
CREATE VIEW "views"."Dialogue Turns" AS (
SELECT
	to_char(d.completed_at AT TIME ZONE 'Asia/Kolkata', 'FMDDth Mon, YYYY, FMHH12:MI AM') AS "Completed At",
	COALESCE(u.name, u.phone_number, 'User #' || d.user_id::text) AS "User",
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
	ON u.id = d.user_id
ORDER BY d.completed_at DESC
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
	ON d.user_id = u.id
GROUP BY u.id
ORDER BY COALESCE(MAX(d.completed_at), u.created_at) DESC
		);
