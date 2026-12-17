---
name: overview
description: Map a module, package or directory on one screen. Use for an architecture diagram, dependencies or a bird’s-eye view.
---

# Module map

Use [the shared output guide](../../references/output.md). Lead with a
terminal diagram, roughly 100 columns wide. Show callers, parts and effects.

```
chat/handler.py ×3 ─┐
jobs/digest.py  ×1 ─┴─→ send.py ─┬─→ prefs.py
                                 ├─→ SQLite · notifications
                                 └─→ email API
                        legacy.py  ✗     push.py  ✗? config
```

Underneath, give the purpose, the surprise and the highest-risk spot
with a line reference. Use ✗ for unused code and ✗? when dynamic use is
plausible. The optional `scripts/overview-facts PATH` measures text
matches and churn. Distinguish hits from verified callers.

For an interactive map, use [artifact.html](artifact.html). Replace the
title and the example JSON in script#map. Keep IDs consistent across edges,
escape literal < as \u003c in JSON, and label the counting method.
