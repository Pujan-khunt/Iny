# Specification: Autonomous WhatsApp Test Client & MCP Server

## 1. Overview & Problem Statement

_Status: [Confirmed]_

### 1.1 Context & Background

Iny is an autonomous, zero-trust WhatsApp student assistant for Scaler School of Technology. Developing and testing features (such as mess meal queries, food announcement ingestion, admin triage commands, and multi-turn conversational ReAct agent behaviors) currently requires manual end-to-end verification. A human developer must open WhatsApp on a physical smartphone, type a message to the bot or post to a group, wait for the response, and visually inspect the output.

### 1.2 Identified Gaps

1. **High Manual Friction**: Manual testing prevents rapid, automated Red-Green-Refactor cycles and makes automated regression testing impossible.
2. **Lack of Autonomous Agent Verification**: AI coding agents working on Iny features (such as in isolated git worktrees) cannot independently verify that their changes work end-to-end against a live running bot instance.
3. **Safety & Isolation Risks**: Using an unconstrained WhatsApp sender risks accidentally messaging real students, faculty, or production broadcast groups during development.
4. **LLM Tool Ambiguity**: Having generic "send" tools causes LLM agents to hallucinate which tool to use (e.g. fire-and-forget vs. awaiting response).
5. **Stdio Protocol Conflict**: MCP servers communicate via JSON-RPC over `stdio`. Interactive QR code printing and verbose Baileys/Pino logging on `stdout` corrupts the JSON-RPC communication stream, crashing the MCP client.

### 1.3 Goals & Success Metrics

- **Dedicated MCP Server (`iny-whatsapp-tester`)**: Exposes domain-distinct, strictly scoped tools (`chat_with_bot`, `post_announcement_to_group`, `get_recent_messages`, `get_connection_status`, `drain_inbox`) to Antigravity and automated test harnesses.
- **Dual Destination Guardrails**:
  - `chat_with_bot`: Locked strictly to `INY_BOT_JID`.
  - `post_announcement_to_group`: Locked strictly to `INY_TEST_GROUP_JID` (supporting text and media attachments like PDFs/images).
  - Zero ability for the AI agent to specify arbitrary recipient JIDs or phone numbers.
- **Worktree-Persistent Host Storage**: Session credentials and Signal keys reside in `~/.iny/test_whatsapp_auth/` using Baileys native `useMultiFileAuthState`. It survives Docker container teardowns (`docker compose down -v`), database migrations, and is shared across all git worktrees.
- **Dedicated Log File & Clean Stdio**: All Baileys, Pino, and MCP server runtime logs write directly to `~/.iny/logs/test-client-mcp.log`. Interactive pairing is handled out-of-band via `npm run test-client:login`, keeping `stdout` 100% clean for JSON-RPC.
- **Zero-Gatekeeping Evidence Envelope**: `chat_with_bot` provides the agent with complete, unredacted test evidence: parsed text, emoji reactions, roundtrip latency (`durationMs`), IST timestamp, stanza ID, and the raw Baileys message object.

---

## 2. System Architecture & Boundaries

```mermaid
flowchart TD
    subgraph HostEnvironment ["Developer Host Machine"]
        subgraph AuthStorage ["Filesystem: ~/.iny/test_whatsapp_auth/"]
            CREDS["creds.json & signal keys"]
        end

        subgraph LogStorage ["Dedicated Logging: ~/.iny/logs/"]
            LOGFILE["test-client-mcp.log"]
        end

        subgraph PairingCLI ["Pairing CLI (Out-of-band)"]
            LOGIN["npm run test-client:login"]
            LOGIN -->|Saves creds| CREDS
        end

        subgraph MCPServer ["MCP Server (iny-whatsapp-tester)"]
            STDIO["JSON-RPC over stdio"]
            TOOLS["Tools: chat_with_bot, post_announcement_to_group, etc."]
            SOCKET["Baileys Socket Connection Manager"]
            AWAITER["Full-Duplex Response Awaiter & Fencing"]
            BUFFER["Recent Messages Ring Buffer"]

            STDIO <--> TOOLS
            TOOLS --> SOCKET
            TOOLS --> AWAITER
            TOOLS --> BUFFER
            SOCKET -->|Reads creds| CREDS
            SOCKET & TOOLS & AWAITER -->|All logs| LOGFILE
        end

        subgraph AgentClient ["AI Agent / Antigravity"]
            AGENT["AI Agent / Test Runner"]
            AGENT <-->|JSON-RPC stdio| STDIO
        end
    end

    subgraph WhatsAppCloud ["WhatsApp Network (WA Web Socket)"]
        WASERVER["WhatsApp Servers"]
    end

    subgraph DirectChatTarget ["Iny Bot (Direct Chat)"]
        INY["Iny Bot Process (INY_BOT_JID)"]
    end

    subgraph GroupChatTarget ["Food Announcements Group"]
        GROUP["Test Group (INY_TEST_GROUP_JID)"]
    end

    SOCKET <-->|Encrypted WS| WASERVER
    WASERVER <-->|1-on-1 Chat| INY
    WASERVER -->|Broadcast| GROUP
```

### 2.1 Component Boundaries

1. **Pairing CLI (`scripts/test-client-login.ts`)**:
   - Out-of-band terminal script executed by the developer once during initial setup.
   - Prompts for pairing code (or prints terminal QR code).
   - Writes authentication tokens to `~/.iny/test_whatsapp_auth/`.
   - Exits upon successful connection.

2. **Baileys Test Client Core (`src/test-client/`)**:
   - `TestClientConfig`: Resolves configuration from environment variables (`TEST_WHATSAPP_AUTH_DIR`, `TEST_WHATSAPP_LOG_FILE`, `INY_BOT_JID`, `INY_TEST_GROUP_JID`).
   - `TestClientSocketManager`: Manages WebSocket lifecycle, credentials loading, automatic reconnection for Baileys restart codes (515, 428), and socket readiness state.
   - `TestMessageAwaiter`: Manages 1-on-1 message correlation, timestamp fencing, presence/reaction aggregation, and timeout handling.
   - `RecentMessagesBuffer`: In-memory ring buffer capturing the last 50 incoming messages segmented by sender JID.

3. **MCP Server Entrypoint (`src/test-client/mcp/index.ts`)**:
   - Model Context Protocol server exposing tool definitions over stdio.
   - Enforces fail-fast behavior if `~/.iny/test_whatsapp_auth/` is missing credentials.
   - Redirects all logging exclusively to `~/.iny/logs/test-client-mcp.log`.

---

## 3. Tool Specifications & API Contracts

### 3.1 `chat_with_bot`

Sends a direct text message to the locked Iny bot (`INY_BOT_JID`) and awaits its conversational reply.

#### Input Schema

```json
{
	"type": "object",
	"properties": {
		"message": {
			"type": "string",
			"description": "The text message to send to the Iny bot in a 1-on-1 chat."
		},
		"timeoutMs": {
			"type": "number",
			"description": "Maximum time in milliseconds to wait for the bot's response. Defaults to 45000 (45s). Maximum is 120000 (2 minutes).",
			"default": 45000
		}
	},
	"required": ["message"]
}
```

#### Output Schema (Evidence Envelope)

```json
{
	"success": true,
	"replyText": "Hey! Today's lunch at Cheftalk Regular is Paneer Butter Masala, Dal Makhani, Rice, Roti, and Salad.",
	"reaction": "👍",
	"durationMs": 4820,
	"sentTimestamp": "2026-11-21T11:15:00.120+05:30",
	"receivedTimestamp": "2026-11-21T11:15:04.940+05:30",
	"sentMessageId": "3EB0ABC123456789",
	"replyMessageId": "3EB0DEF987654321",
	"rawMessage": {
		"key": {
			"remoteJid": "919999999999@s.whatsapp.net",
			"fromMe": false,
			"id": "3EB0DEF987654321"
		},
		"message": {
			"conversation": "Hey! Today's lunch at Cheftalk Regular is Paneer Butter Masala, Dal Makhani, Rice, Roti, and Salad."
		},
		"messageTimestamp": 1795240504
	}
}
```

#### Error Contract

If the bot does not respond within `timeoutMs`, or the connection drops:

```json
{
	"success": false,
	"error": "TIMEOUT",
	"message": "Timed out waiting for Iny bot reply after 45000ms. No incoming text message received after sent timestamp 2026-11-21T11:15:00.120+05:30.",
	"durationMs": 45005,
	"sentMessageId": "3EB0ABC123456789"
}
```

---

### 3.2 `post_announcement_to_group`

Simulates an administrator posting an operational announcement or weekly menu (text, image, or PDF attachment) to the test Food Announcements group (`INY_TEST_GROUP_JID`). The bot silently ingests this announcement into its background queue and does not reply in the group.

#### Input Schema

```json
{
	"type": "object",
	"properties": {
		"text": {
			"type": "string",
			"description": "Text body of the operational announcement or caption for the media attachment."
		},
		"mediaPath": {
			"type": "string",
			"description": "Absolute or workspace-relative path to a local image (JPEG, PNG) or PDF document to attach to the announcement."
		}
	}
}
```

_Validation Constraint_: At least one of `text` or `mediaPath` must be provided. If `mediaPath` is specified, the file must exist and be readable.

#### Output Schema

```json
{
	"success": true,
	"sentMessageId": "3EB0ABC123456789",
	"sentTimestamp": "2026-11-21T11:15:00.120+05:30",
	"targetGroupJid": "120363000000000000@g.us",
	"hasMedia": true,
	"mediaType": "application/pdf"
}
```

---

### 3.3 `get_recent_messages`

Retrieves recent incoming messages captured by the test client from a specified target.

#### Input Schema

```json
{
	"type": "object",
	"properties": {
		"target": {
			"type": "string",
			"enum": ["bot", "group"],
			"description": "Target source to retrieve messages from: 'bot' for 1-on-1 bot chat (INY_BOT_JID), or 'group' for the test announcements group (INY_TEST_GROUP_JID).",
			"default": "bot"
		},
		"limit": {
			"type": "number",
			"description": "Maximum number of recent messages to return. Defaults to 5. Maximum is 20.",
			"default": 5
		}
	}
}
```

#### Output Schema

```json
{
	"target": "bot",
	"targetJid": "919999999999@s.whatsapp.net",
	"count": 2,
	"messages": [
		{
			"messageId": "3EB0DEF987654321",
			"timestamp": "2026-11-21T11:15:04.940+05:30",
			"text": "Hey! Today's lunch at Cheftalk Regular is Paneer Butter Masala...",
			"hasMedia": false,
			"reaction": "👍"
		}
	]
}
```

---

### 3.4 `get_connection_status`

Queries the socket connectivity, pairing state, and destination configuration.

#### Input Schema

```json
{
	"type": "object",
	"properties": {}
}
```

#### Output Schema

```json
{
	"isConnected": true,
	"phoneNumber": "918888888888",
	"targetBotJid": "919999999999@s.whatsapp.net",
	"targetGroupJid": "120363000000000000@g.us",
	"authDir": "/home/pujan/.iny/test_whatsapp_auth",
	"logFile": "/home/pujan/.iny/logs/test-client-mcp.log",
	"uptimeSeconds": 1420
}
```

---

### 3.5 `drain_inbox`

Flushes any unconsumed or lingering messages from the internal buffer, guaranteeing an isolated clean slate for subsequent test assertions.

#### Input Schema

```json
{
	"type": "object",
	"properties": {}
}
```

#### Output Schema

```json
{
	"success": true,
	"drainedCount": 2,
	"timestamp": "2026-11-21T11:15:00.000+05:30"
}
```

---

## 4. Operational Invariants & Edge Cases

### 4.1 Strict Destination Lock (Zero-Trust Scoping)

- The test client **never** accepts arbitrary recipient JIDs or phone numbers from the AI agent.
- `chat_with_bot` strictly delivers to `INY_BOT_JID`.
- `post_announcement_to_group` strictly delivers to `INY_TEST_GROUP_JID`.
- If either variable is missing from the environment, the respective tool immediately errors out: `MISSING_CONFIG: Required target JID is not configured`.

### 4.2 Stale Reply Fencing

- When `chat_with_bot` executes:
  1. The internal buffer of received messages is drained.
  2. The send timestamp `t_sent` is recorded via monotonic clock and wall-clock.
  3. The await listener only resolves on messages where `msg.key.remoteJid === INY_BOT_JID`, `msg.key.fromMe === false`, and `msg.messageTimestamp >= t_sent`.
  4. Messages matching previous requests or received prior to `t_sent` are safely ignored.

### 4.3 Presence & Non-Substantive Message Filtering

- WhatsApp messages include typing states (`presence`), delivery receipts, and protocol messages.
- The awaiter filters out presence and protocol stanzas, continuing to wait until a message containing actual content (`conversation`, `extendedTextMessage`, or media caption) arrives.
- Emoji reactions (`reactionMessage`) pointing to the current turn are captured and attached to the return envelope under `reaction`.

### 4.4 Socket Lifecycle & Baileys Restart Loop Handling

- WhatsApp Web connections routinely trigger disconnect codes:
  - `515` (`restart required`): Baileys requires creating a new socket instance with the same credentials.
  - `428` (`connection closed / precondition required`): Transient socket drop.
- `TestClientSocketManager` handles these codes automatically:
  - Closes the dead socket cleanly.
  - Re-initializes the socket with exponential backoff (starting at 1s up to max 10s).
  - Preserves any active `chat_with_bot` promises if the reconnect finishes within the remaining request timeout.
- Unrecoverable codes (e.g. `401 Unauthorized` / logged out): Emits `UNAUTHORIZED` and requires running `npm run test-client:login`.

### 4.5 Stdio Safety & Dedicated Log File

- `console.log`, `process.stdout.write`, and Baileys default Pino logger instances are strictly banned from writing to `process.stdout` in the MCP process.
- All logs (Baileys socket traces, MCP requests, tool execution errors) stream into `~/.iny/logs/test-client-mcp.log` via a dedicated file-transport Pino logger.

---

## 5. Verification & Acceptance Criteria

1. **Standalone Login Script Verification**:
   - Running `npm run test-client:login` when unauthenticated prompts for pairing and persists valid `creds.json` to `~/.iny/test_whatsapp_auth/`.
   - Running `npm run test-client:login` when already authenticated reports status without re-prompting.

2. **MCP Tool Integration Verification**:
   - `get_connection_status` returns `isConnected: true` and the correct `targetBotJid` and `targetGroupJid`.
   - `chat_with_bot` sends a question (e.g. `"What is for lunch today?"`), waits for Iny to process via its ReAct agent, and returns the full evidence envelope with `replyText`, `durationMs`, and `rawMessage`.
   - `post_announcement_to_group` sends a text announcement or menu PDF to the test group, returning the message ID and delivery timestamp.
   - `get_recent_messages` accurately retrieves messages from either `bot` or `group`.
   - `drain_inbox` resets internal buffers.

3. **Failure Mode Verification**:
   - A short timeout (`timeoutMs: 1000`) on `chat_with_bot` correctly triggers a clean `TIMEOUT` error envelope without hanging or crashing the MCP server.
   - Missing `~/.iny/test_whatsapp_auth/` produces an actionable error message directing the user to run `npm run test-client:login`.
   - Missing media files on `post_announcement_to_group` immediately return a clear file-not-found validation error.
