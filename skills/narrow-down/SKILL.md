---
name: narrow-down
description: Annotate a function, type or file, or explain its contract, guarantees and assumptions.
---

# Annotated source

Use [the shared output guide](../../references/output.md). For a contract
question, lead with the biggest gap between what callers rely on and what
the code guarantees. Show the enforcement point or a counterexample.
Stop there if that answers the question. When a page is wanted, use `deck artifact contract`.

For a close-up, start with the path and line span, signature and job.
Show dependencies in both directions.

```
handler.py ─┐
digest.py  ─┴─→ send() ─┬─→ is_muted()
                        ├─→ INSERT notifications
                        └─→ POST email
```

Walk the interesting chunks by line range. Pair each consequential
assumption with its enforcement point or “nothing found”. For non-obvious
choices explain why it works this way, citing the commit or note. Call
out sharp edges for someone changing this code.

When a page is wanted for a close-up, use `deck artifact source`. Include the exact source, real line numbers and null for missing enforcement.
