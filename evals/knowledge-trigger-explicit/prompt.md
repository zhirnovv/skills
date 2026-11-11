---
max_turns: 6
allowed_tools: [Read, Glob, Grep, Skill, Agent]
---

Add to the repo's knowledge: we never use ORM cascades on the orders table, because the nightly archive job relies on soft deletes.
