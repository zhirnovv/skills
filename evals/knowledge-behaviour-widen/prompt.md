---
max_turns: 15
allowed_tools: [Read, Glob, Grep, Skill, Agent, Bash, Write, Edit]
---

Add to the repo's knowledge: don't add a Postgres trigger on the orders table, last time it broke the nightly archive job because the archive job's bulk deletes fired it.
