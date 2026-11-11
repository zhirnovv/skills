---
max_turns: 6
allowed_tools: [Read, Glob, Grep, Skill, Agent]
---

Record this as a project decision: audit rows go to a separate database, because ops needs separate retention. We rejected a partitioned table in the main DB.
