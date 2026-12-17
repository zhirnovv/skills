---
name: narrow-down
description: Give an annotated close-up of a function, type, block or file, including dependencies, assumptions and sharp edges.
---

# Annotated source

Use [the shared output guide](../../references/output.md). Start with the
path and line span, signature and job. Show dependencies in both directions.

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

For an interactive close-up use [artifact.html](artifact.html). Replace the
title and the example JSON in script#unit. Use exact source, real line
numbers and null for missing enforcement. Escape literal < as \u003c in JSON.
