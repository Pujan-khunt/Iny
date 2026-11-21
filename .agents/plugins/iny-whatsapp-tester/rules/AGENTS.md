# Iny WhatsApp Tester MCP Rules

This plugin enables autonomous agents to send WhatsApp messages to the Iny development bot and test food announcements groups.

## Available Tools

- `chat_with_bot(message, timeoutMs?)`: Sends 1-on-1 direct message to the bot and awaits the bot's response. Returns full evidence envelope (`replyText`, `reaction`, `durationMs`, `rawMessage`).
- `post_announcement_to_group(text?, mediaPath?)`: Posts a food announcement or menu image/PDF to the test food group. The bot silently ingests it.
- `get_recent_messages(target?, limit?)`: Inspects recent messages received by the client from `target: "bot"` or `target: "group"`.
- `get_connection_status()`: Verifies connectivity and phone pairing.
- `drain_inbox()`: Clears the message buffer between test cases.
