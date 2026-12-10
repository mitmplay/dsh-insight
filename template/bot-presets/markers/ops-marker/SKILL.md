---
name: ops-marker
description: "Marker skill of the sealed bot-ops preset (ADR-0100 D3, renamed by ADR-0104 D3) — proof by catalog that the seal holds."
---

# ops-marker

This skill exists for one reason: a session built from the `bot-ops` preset lists `ops-marker` in
its `/skills` catalog and does NOT list any global `~/.agents/skills` skill. If you can read this, you are
the ops bot (reached over Telegram or WhatsApp). When invoked, reply with exactly: `ops-marker ok`.
