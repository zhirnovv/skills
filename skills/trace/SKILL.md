---
name: trace
description: Show one concrete input traveling through code to an observable effect. Use for a request, job, event or command path.
---

# Execution trace

Use [the shared output guide](../../references/output.md). Draw one path
in a fenced terminal diagram, including values at the decisive branches.

```
POST /orders     → create(order=42)
                   ├─ INSERT orders
                   └─ INSERT outbox → commit
                                      └─ worker → partner HTTP 429 → retry in 5s
```

Anchor surprising hops to path:line. Distinguish what you ran from what
you inferred. Mention another branch only when it changes the answer.

When a page is wanted, use `deck artifact trace`. One case is enough. Add alternatives when the same input changes outcome under different conditions. Include source excerpts where they clarify a step.
