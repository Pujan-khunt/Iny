---
name: inspect-logs
description: Use to inspect, tail, and diagnose application runtime logs from development sessions without manual user proxying.
---

# Inspect Application Logs

Use this skill when investigating runtime errors, inspecting webhook delivery, diagnosing dialogue pipeline failures, tracing food menu ingestion events, or checking live operational behavior.

## Standard Runbook

### 1. Triage Errors First

Whenever investigating an unexpected failure, check for exceptions and error stack traces first:

```bash
npx tsx .agents/skills/inspect-logs/scripts/inspect-logs.ts --errors-only --tail 15
```

### 2. Inspect Recent Operational Context

To inspect recent normal application events (e.g. inbound messages, adapter calls, database queries):

```bash
npx tsx .agents/skills/inspect-logs/scripts/inspect-logs.ts --tail 30 --since 15minutes
```

### 3. Filter by User JID, WhatsApp Group, or Component

To trace events related to a specific WhatsApp sender, group, or component:

```bash
npx tsx .agents/skills/inspect-logs/scripts/inspect-logs.ts --grep <identifier-or-keyword> --tail 25
```

### 4. Inspect a Specific Session Log File

To list available session log files:

```bash
npx tsx .agents/skills/inspect-logs/scripts/inspect-logs.ts --list
```

To query a specific historical log file:

```bash
npx tsx .agents/skills/inspect-logs/scripts/inspect-logs.ts --file logs/app-YYYY-MM-DDTHH-mm-ss.log --tail 50
```

### 5. Follow in Real Time (Background Monitoring)

When running an automated test or awaiting external WhatsApp events, stream the active log file in real time:

```bash
tail -f logs/latest.log | npx pino-pretty
```

## Agent Guardrails

- **Context Window Conservation:** Never run unbounded log dumps. Always specify `--tail` (10 to 50 entries) or a narrow `--since` window (e.g. `5minutes` or `15minutes`).
- **Targeted Grep:** Use `--grep` to isolate relevant turn IDs or JIDs rather than reading through unrelated background events.
- **Root Cause Evidence:** For runtime exceptions, inspect the formatted stack trace and `context` fields to identify the exact failing line and inputs before attempting code modifications.
