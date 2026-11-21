# Autonomous WhatsApp Test Client & MCP Server Low-Level Design

**Spec Reference:** docs/specs/2026-11-21-agent-whatsapp-test-client-spec.md  
**Date:** 2026-11-21  
**Status:** DRAFT
<!-- Status must remain DRAFT until explicitly approved by the human partner -->

---

## 1. Module Map

The autonomous WhatsApp test client and MCP server subsystem is partitioned into modular, highly cohesive units adhering strictly to the Iny Low-Level Design Constitution (< 150 lines per file, < 40 lines per function, nesting depth <= 3, constructor dependency injection, zero slop):

| File Path                                             | Zone             | Single Responsibility                                                                                                                                           | Does NOT Do                                                         |
| :---------------------------------------------------- | :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| `src/test-client/config/TestClientConfig.ts`          | Outbound Adapter | Loads, validates, and provides immutable test client configuration from environment variables.                                                                  | Does NOT perform file I/O or initialize network sockets.            |
| `src/test-client/logging/TestClientLogger.ts`         | Outbound Adapter | Creates and manages a dedicated Pino file logger writing strictly to `~/.iny/logs/test-client-mcp.log`.                                                         | Does NOT write to `process.stdout` or format MCP JSON-RPC messages. |
| `src/test-client/socket/TestClientSocketManager.ts`   | Outbound Adapter | Manages the Baileys WebSocket lifecycle for the test client with native `useMultiFileAuthState` and auto-reconnect logic (codes 515, 428).                      | Does NOT handle message correlation or execute MCP tools.           |
| `src/test-client/messaging/RecentMessagesBuffer.ts`   | Outbound Adapter | Maintains an in-memory ring buffer of the last 50 incoming messages segmented by sender JID for inspection and draining.                                        | Does NOT send network packets or manage socket lifecycles.          |
| `src/test-client/messaging/TestMessageAwaiter.ts`     | Outbound Adapter | Correlates sent messages with incoming bot replies using timestamp fencing, filtering presence stanzas while capturing reactions.                               | Does NOT manage socket reconnects or parse CLI arguments.           |
| `src/test-client/messaging/TestMessageSender.ts`      | Outbound Adapter | Dispatches text messages to `INY_BOT_JID` and group announcements (with optional image/PDF media) to `INY_TEST_GROUP_JID`.                                      | Does NOT await replies or manage authentication state.              |
| `src/test-client/mcp/TestClientMcpServer.ts`          | Inbound Adapter  | Exposes the 5 domain tools (`chat_with_bot`, `post_announcement_to_group`, `get_recent_messages`, `get_connection_status`, `drain_inbox`) over stdio transport. | Does NOT execute raw Baileys socket primitives directly.            |
| `src/test-client/mcp/index.ts`                        | Inbound Adapter  | Composition root and process entrypoint for the MCP server.                                                                                                     | Does NOT define tool schemas or implement business logic.           |
| `scripts/test-client-login.ts`                        | Inbound Adapter  | Out-of-band interactive terminal pairing script for initial QR or pairing code generation.                                                                      | Does NOT run the MCP server or process agent tool calls.            |
| `.agents/plugins/iny-whatsapp-tester/plugin.json`     | Tool             | Plugin metadata manifest for Antigravity integration.                                                                                                           | Does NOT execute runtime logic.                                     |
| `.agents/plugins/iny-whatsapp-tester/mcp_config.json` | Tool             | Configuration wiring the MCP server executable into Antigravity.                                                                                                | Does NOT execute runtime logic.                                     |
| `.agents/plugins/iny-whatsapp-tester/rules/AGENTS.md` | Tool             | Agent behavioral rulebook defining tool contracts and usage guardrails for Antigravity.                                                                         | Does NOT execute runtime logic.                                     |

---

## 2. Inward Dependency Graph

```mermaid
graph TD
    subgraph PluginLayer [".agents/plugins/iny-whatsapp-tester/"]
        PluginManifest["plugin.json & mcp_config.json"]
        AgentRules["rules/AGENTS.md"]
    end

    subgraph Entrypoints ["Process Entrypoints"]
        McpEntry["src/test-client/mcp/index.ts"]
        LoginCli["scripts/test-client-login.ts"]
    end

    subgraph Adapters ["Test Client Subsystem (src/test-client/)"]
        McpServer["TestClientMcpServer (Inbound)"]
        Config["TestClientConfig (Outbound)"]
        Logger["TestClientLogger (Outbound)"]
        SocketMgr["TestClientSocketManager (Outbound)"]
        MsgSender["TestMessageSender (Outbound)"]
        Awaiter["TestMessageAwaiter (Outbound)"]
        Buffer["RecentMessagesBuffer (Outbound)"]
    end

    subgraph ExternalLibraries ["External / Host Infrastructure"]
        Baileys["@whiskeysockets/baileys"]
        McpSdk["@modelcontextprotocol/sdk"]
        Pino["pino"]
        FileSystem["~/.iny/test_whatsapp_auth/<br/>~/.iny/logs/test-client-mcp.log"]
    end

    PluginManifest -.->|spawns| McpEntry
    McpEntry --> Config
    McpEntry --> Logger
    McpEntry --> SocketMgr
    McpEntry --> McpServer
    LoginCli --> Config
    LoginCli --> SocketMgr

    McpServer --> MsgSender
    McpServer --> Awaiter
    McpServer --> Buffer
    McpServer --> SocketMgr
    McpServer --> Config
    McpServer --> McpSdk

    MsgSender --> SocketMgr
    MsgSender --> Config
    Awaiter --> SocketMgr
    Awaiter --> Buffer
    Buffer --> SocketMgr

    SocketMgr --> Baileys
    SocketMgr --> Logger
    SocketMgr --> FileSystem
    Logger --> Pino
    Logger --> FileSystem
```

### Directional Verification Checklist

- [x] Clear modular separation: Subsystem components live under `src/test-client/`.
- [x] Inbound entrypoints (`src/test-client/mcp/index.ts`, `scripts/test-client-login.ts`) act as controllers orchestrating test client adapters.
- [x] MCP tools interact exclusively with collaborators (`TestMessageSender`, `TestMessageAwaiter`, `RecentMessagesBuffer`, `TestClientSocketManager`).
- [x] Zero outward leakage: All logging is routed through `TestClientLogger` directly to the dedicated file, completely decoupling MCP stdio from runtime traces.
- [x] Zero cyclic imports exist across the dependency graph.

---

## 3. Constitution Compliance Pre-Check

- [x] **Rule 1 (Port-First Contract):** All test client collaborators expose explicit, strongly-typed TypeScript interfaces (`TestClientConfigValues`, `EvidenceEnvelope`, `ConnectionStatusResult`, `RecentMessageItem`).
- [x] **Rule 2 (Inward Boundary Isolation):** Inbound `TestClientMcpServer` and `test-client-login.ts` delegate to focused outbound collaborators; no direct inline socket hacking in controllers.
- [x] **Rule 3 (Tool Boundary Isolation):** MCP tools in `TestClientMcpServer` declare strict Zod schemas and depend directly on injected collaborators.
- [x] **Rule 4 (150-Line Source File Limit):**
  - `TestClientConfig.ts`: ~45 lines
  - `TestClientLogger.ts`: ~40 lines
  - `TestClientSocketManager.ts`: ~125 lines
  - `RecentMessagesBuffer.ts`: ~55 lines
  - `TestMessageAwaiter.ts`: ~110 lines
  - `TestMessageSender.ts`: ~70 lines
  - `TestClientMcpServer.ts`: ~135 lines
  - `src/test-client/mcp/index.ts`: ~35 lines
  - `scripts/test-client-login.ts`: ~75 lines
- [x] **Rule 5 (40-Line Function Limit):** Every method (e.g. `sendTextMessage`, `sendMediaMessage`, `awaitReply`, `reconnect`, `handleDisconnect`) is strictly under 35 lines.
- [x] **Rule 6 (3-Level Nesting Limit):** Control flow nesting depth will not exceed 2 levels; guard clauses, early returns, and extracted helpers are utilized.
- [x] **Rule 7 (No Test-Only Exports):** All exported classes and helper functions are consumed in the production MCP server or login CLI.
- [x] **Rule 8 (Single Responsibility & Cohesion):** `TestMessageSender` only sends; `TestMessageAwaiter` only awaits and correlates; `RecentMessagesBuffer` only caches and slices.
- [x] **Rule 9 (Zero Speculative Boilerplate):** Zero unused abstract classes, no phantom queues, and no generic event dispatchers.
- [x] **Rule 10 (Strict Convention Conformance):** Extensionless imports, constructor dependency injection, explicit error handling, and clean JSDoc without em dashes.

---

## 4. Canonical Codebase References

1. **`src/adapters/outbound/whatsapp/BaileysConnectionManager.ts`**:
   - _Pattern Modeled:_ Connection event handling (`connection.update`), status inspection, and safe Baileys socket re-creation on disconnects.
2. **`src/adapters/outbound/whatsapp/BaileysMessageSenderAdapter.ts`**:
   - _Pattern Modeled:_ Safe message payload formation (`sendMessage`), remote JID formatting, and socket readiness verification.

---

## 5. "Declined to Build" List

| Considered Abstraction                    | Reason Declined (YAGNI / Anti-Slop Rationale)                                                                                                              |
| :---------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Generic Multi-Tenant Account Registry** | Unnecessary complexity. The test client uses a single dedicated test phone number configured in `~/.iny/test_whatsapp_auth/`.                              |
| **Bidirectional MCP Webhooks**            | Out of scope. Standard JSON-RPC stdio tool execution with promise-based response awaiting is the standard pattern for Antigravity agents.                  |
| **PostgreSQL Database Session Adapter**   | Rejected during brainstorming in favor of filesystem `~/.iny/test_whatsapp_auth/` for true Docker decoupling and seamless multi-worktree persistence.      |
| **Arbitrary Recipient JID Input**         | Dangerous. Rejected to enforce zero-trust security guardrails: direct chats are locked to `INY_BOT_JID`, announcements are locked to `INY_TEST_GROUP_JID`. |

---

## 6. Implementation Readiness Verification

- [x] Every file path in the Module Map has a defined zone and boundary constraint.
- [x] All 5 tools from the approved specification (`chat_with_bot`, `post_announcement_to_group`, `get_recent_messages`, `get_connection_status`, `drain_inbox`) are accounted for in `TestClientMcpServer.ts`.
- [x] The dedicated log file `~/.iny/logs/test-client-mcp.log` is encapsulated in `TestClientLogger.ts`.
- [x] Out-of-band authentication script `scripts/test-client-login.ts` isolates pairing from the MCP stdio stream.
