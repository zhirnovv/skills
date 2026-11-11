---
max_turns: 6
allowed_tools: [Read, Glob, Grep, Skill, Agent]
---

Write this down for the repo so whoever touches billing next knows it: Stripe webhooks can arrive twice, so every handler must be idempotent.
