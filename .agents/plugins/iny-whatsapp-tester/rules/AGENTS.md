# Iny WhatsApp Tester MCP Rules

This plugin enables autonomous agents to send WhatsApp messages to the Iny development bot and test food announcements groups.

## Available Tools

- `chat_with_bot(message, timeoutMs)`: Sends 1-on-1 direct message to the bot and awaits the bot's response (`timeoutMs`: `1000`–`300000`). Returns full evidence envelope (`replyText`, `reaction`, `durationMs`, `rawMessage`).
- `post_announcement_to_food_announcements_group(text?, mediaPath?)`: Posts a food announcement or menu image/PDF to the test Food Announcements group (at least one of `text` or `mediaPath` is required). The bot silently ingests it.
- `get_recent_messages(target, limit)`: Inspects recent messages received by the client from `target: "bot"` or `"food_announcements_group"` (`limit`: `1`–`50`).
- `get_connection_status()`: Verifies connectivity and phone pairing.
- `drain_inbox()`: Clears the message buffer between test cases.
