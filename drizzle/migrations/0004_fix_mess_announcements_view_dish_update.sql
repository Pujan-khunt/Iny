DROP VIEW "views"."Mess Announcements";--> statement-breakpoint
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
		);