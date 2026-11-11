---
max_turns: 15
allowed_tools: [Read, Glob, Grep, Skill, Agent, Bash, Write, Edit]
---

Record this decision: audit rows go to a separate database, because ops needs separate retention for them. We rejected a partitioned table in the main DB because retention would still be tied to main DB backups. It's based on the prior-art research we did.
