# Iny Cross-Subsystem Refactoring Handoffs

This file tracks agreed architectural decisions and cleanup handoffs discovered while refactoring one subsystem that belong to a future subsystem's dedicated session. Remove items once completed.

## Test Client MCP (`src/test-client/mcp/`)

- **Fix `suppressLibsignalLogs()` call order in `src/test-client/mcp/index.ts`:** Lines 11–13 call `suppressLibsignalLogs()` before overwriting `console.info = (...args) => console.error(...args)`, which discards the `console.info` ratchet filter. Redirect `console.log`/`console.info` first, then call `suppressLibsignalLogs()`.
