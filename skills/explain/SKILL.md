---
name: explain
description: "Explain code: the contract, guarantees or races of a function, type or file and why it is written that way; an overview of a module or system (architecture, C4, dependencies); or a trace of one request, job or event to its effect. Use to orient someone in unfamiliar code, for a close-up or deep dive, or to answer what a piece of code promises, even when it is pasted in the chat."
---

# Explain code

Pick the scope that answers the question. One is usually enough.

| Asked about | Do this |
|---|---|
| A system, package or module | The map below |
| One function, type or file, or what it guarantees | [Unit](references/unit.md) |
| What happens to one input, or where it stops | [Path](references/path.md) |

Read the unit or path guide before answering at that scope. Every answer
follows [the output guide](references/output.md).

## The map

Start with the smallest diagram that answers the question. Name the parts in
project language. Label arrows with what moves or happens. Attach a decision
to the box or connection it explains, with a Git note or source reference.
Leave unknown motives out. For a quick answer, draw it in the terminal.

```
Checkout ── saves order + event ──→ SQLite ←── polls ── Worker ── sends ──→ Reporting
```

`scripts/module-facts PATH` measures text matches and churn. Distinguish hits
from verified callers.

When a page is wanted, build it from a starter, wherever it is saved. In a Deck
page with more to say, put the same data in `<deck-map>` or `<deck-diagram>`
between the paragraphs instead.

- **A module or package**, at file level: `deck artifact map`. Show callers,
  parts and effects. A file can include a short `code` excerpt and its `start`
  line, or a `why` with a supporting `ref`.
- **A system, or how parts work together**: `deck artifact diagram`. Put related
  nodes in adjacent columns, with an id unique within the view. Links use from,
  to and label. Add why, ref or code only where useful. For C4, start at the
  requested level, put a closer view in a node's `inside` field and set `level`
  to Context, Containers, Components or Code. Stop when the reader can answer
  the question.
