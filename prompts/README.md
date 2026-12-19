# Versioned Prompts

All runtime LLM prompts live here as `<subsystem>/<name>.v<N>.md` files with YAML frontmatter (`subsystem`, `name`, `version`, `changelog`). On startup, `PostgresPromptRegistryAdapter.syncFromDisk` validates each version's SHA-256 hash against PostgreSQL (`prompt_versions`) and caches the latest version per prompt.

Never edit an existing prompt version after it has been committed or synced—add `<name>.v<N+1>.md` instead so `syncFromDisk` does not reject the SHA-256 mismatch.

## `agent/`

- `system` (`system.v1.md`): Conversational system prompt governing Iny's persona, WhatsApp formatting rules, mess tool discipline/routing, and response contract.

## `mess_ingestion/`

- `classify` (`classify.v5.md`): Coarse gate classifying inbound notices into `menu`, `announcement`, or `unsupported`.
- `extract_menu` (`extract_menu.v5.md`): Multimodal extractor converting menu PDFs, photos, or `.xlsx` spreadsheets into structured meal slots.
- `extract_announcement` (`extract_announcement.v4.md`): Extractor converting operational notices into `location_split`, `timing_adjustment`, `dish_update`, or `meal_swap` records.
- `verify` (`verify.v6.md`): Independent 3-state auditor (`no_issues`, `repair_required`, `unfixable`) comparing candidate extractions against source media, `source.textBody`, `source.pdfEmbeddedText`, and `source.spreadsheet`.
- `repair` (`repair.v4.md`): Surgical repair pass fixing discrepancies flagged by the verifier against the authoritative source.
