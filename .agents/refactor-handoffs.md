# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Prompt Registry Outbound Adapter (`src/adapters/outbound/prompt-registry/`)

- **Remove unused `registerPrompt` write path:** Prompt registration uses `syncFromDisk()` on boot; remove `registerPrompt` and `findExistingPrompt` in `PostgresPromptRegistryAdapter` and `promptSyncHelper` once their tests are updated or retired.
