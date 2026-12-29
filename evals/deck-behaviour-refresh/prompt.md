---
max_turns: 40
allowed_tools: [Read, Glob, Grep, Bash, Write, Edit, Skill]
---

Failed messages shouldn't be lost. Write the ones send_all could not send to failed.json, and add resend_failed() to try them again. Test it and commit it on this branch.
