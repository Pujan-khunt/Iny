# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Test Client MCP (`src/test-client/mcp/`)

- **Fix `suppressLibsignalLogs()` call order in `src/test-client/mcp/index.ts`:** Lines 11–13 call `suppressLibsignalLogs()` before overwriting `console.info = (...args) => console.error(...args)`, which discards the `console.info` ratchet filter. Redirect `console.log`/`console.info` first, then call `suppressLibsignalLogs()`.

## Test Client Config (`src/test-client/config/`)

- **Decouple `authDir` resolution from `INY_BOT_JID` in `src/test-client/config/TestClientConfig.ts`:** `TestClientConfig.load()` throws if `INY_BOT_JID` is missing even though `scripts/test-client-login.ts` only uses `config.authDir`, and uses bare `"os"`/`"path"` imports. Expose a focused `resolveAuthDir()` helper (or Zod-backed config split) and migrate to `node:` imports in Subsystem #10B.
