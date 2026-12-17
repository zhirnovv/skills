---
name: fence
description: Explain why a workaround or unusual choice exists, whether the original reason still holds and what removing it would risk.
---

# Historical rationale

Use [the shared output guide](../../references/output.md). Open with a
verdict on whether the constraint still applies.

- **Then** — cite the introducing change and the decisive evidence from
  its Git note, message, issue or PR. Label any inferred motive.
- **Now** — show what changed or confirm the condition still exists.
- **Removal** — name the regression and the smallest check that would
  catch it.

If the record is silent, say so. Current behavior alone cannot establish
the original intent.

Use `vr artifact rationale` for a longer investigation. Keep the short decision itself in the Git note when appropriate.
