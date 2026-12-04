# Mess Ingestion Prompts

## Classify (`classify`)

Fast-exit coarse gate classifying messages into menu, announcement, or unsupported noise.

## Extract Menu (`extract_menu`)

Multimodal extractor transforming PDF menus, photos, or text schedules into discrete atomic meal slots.

## Extract Announcement (`extract_announcement`)

Extractor transforming operational notices into location splits, timing adjustments, dish updates, or meal swaps.

## Verify (`verify`)

Independent 3-state auditor comparing candidate extraction against ground truth source.

## Repair (`repair`)

Targeted repairer surgically correcting fixable discrepancies identified by the auditor.
