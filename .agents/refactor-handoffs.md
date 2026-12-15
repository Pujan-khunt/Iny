# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Prompt Registry Outbound Adapter (`src/adapters/outbound/prompt-registry/`)

- **Remove unused `registerPrompt` write path:** Prompt registration uses `syncFromDisk()` on boot; remove `registerPrompt` and `findExistingPrompt` in `PostgresPromptRegistryAdapter` and `promptSyncHelper` once their tests are updated or retired.

## Test Client MCP (`src/test-client/mcp/`)

- **Fix `suppressLibsignalLogs()` call order in `src/test-client/mcp/index.ts`:** Lines 11–13 call `suppressLibsignalLogs()` before overwriting `console.info = (...args) => console.error(...args)`, which discards the `console.info` ratchet filter. Redirect `console.log`/`console.info` first, then call `suppressLibsignalLogs()`.

## PostgreSQL Inspection Views (`src/adapters/outbound/views.ts`)

- **Fix `dish_update` JSONB keys in `messAnnouncementsView`:** Lines 134–138 query `a.details->>'newItem'` and `a.details->>'originalItem'` for `addition`, `cancellation`, and `full_replacement`, whereas `MessAnnouncement.ts` stores `addedItem`, `cancelledItem`, and `items` (array). Requires a view migration when updating `views.ts`.
