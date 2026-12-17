---
max_turns: 6
allowed_tools: [Read, Glob, Grep, Skill, Agent]
---

Quick one: page 2 of our paginated list repeats the last item of page 1. The query is `OFFSET page * size - 1`. What's the fix?
