---
name: overview
description: Explain architecture, dependencies or project decisions with a simple diagram, a C4 walkthrough or a module map.
---

# Architecture at a glance

Use [the shared output guide](../../references/output.md). Start with the
smallest diagram that answers the question. Name the parts in project
language. Label arrows with what moves or happens. Attach a decision to
the box or connection it explains, with a Git note or source reference.
Leave unknown motives out.

For a quick answer, draw it in the terminal.

```
Checkout ── saves order + event ──→ SQLite ←── polls ── Worker ── sends ──→ Reporting
```

For a reusable diagram, start with `vr artifact diagram`. Put related
nodes in adjacent columns. Each node needs an id unique within its view.
Links use from, to and label. Add why, ref or code only where useful.

One view is enough for a sketch. For C4, start at the requested level.
Use a node's inside field for a closer view of that node. Set level to
Context, Containers, Components or Code as appropriate. Stop when the
reader can answer the question. Include only the relevant source excerpt.

For file-level exploration, use `vr artifact map`. Show callers, parts
and effects. A file can include a short `code` excerpt and its `start`
line, or a `why` with a supporting `ref`. The optional
`scripts/overview-facts PATH` measures text matches and churn.
Distinguish hits from verified callers.
