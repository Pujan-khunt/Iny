# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Prompt Registry Outbound Adapter (`src/adapters/outbound/prompt-registry/`)

- **Remove unused `registerPrompt` write path:** Prompt registration uses `syncFromDisk()` on boot; remove `registerPrompt` and `findExistingPrompt` in `PostgresPromptRegistryAdapter` and `promptSyncHelper` once their tests are updated or retired.

## WhatsApp Inbound Adapters (`src/adapters/inbound/whatsapp/`)

- **Consistent JID normalization & classification in `WhatsAppMessageNormalizer`:** `normalize()` uses `raw.key.remoteJid.trim().toLowerCase()` instead of `WhatsAppJid.normalize(...)` (leaving device suffixes intact on `chatJid` until downstream adapters normalize again), and `resolveGroupIdentity` / `resolveDirectIdentity` classify `senderType` via `WhatsAppJid.isLidUser(...) ? "lid" : "pn"` as a binary fallback even for non-PN JIDs. Audit during Subsystem #8B.

## Test Client MCP (`src/test-client/mcp/`)

- **Fix `suppressLibsignalLogs()` call order in `src/test-client/mcp/index.ts`:** Lines 11–13 call `suppressLibsignalLogs()` before overwriting `console.info = (...args) => console.error(...args)`, which discards the `console.info` ratchet filter. Redirect `console.log`/`console.info` first, then call `suppressLibsignalLogs()`.
