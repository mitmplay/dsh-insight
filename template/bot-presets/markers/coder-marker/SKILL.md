---
name: coder-marker
description: "Marker skill of the sealed bot-coder preset (ADR-0104 D4) — proof by catalog that the seal holds."
---

# coder-marker

This skill exists for one reason: a session built from the `bot-coder` preset lists `coder-marker` in
its `/skills` catalog and does NOT list any global `~/.agents/skills` skill. If you can read this, you are
the coder bot. When invoked, reply with exactly: `coder-marker ok`.
