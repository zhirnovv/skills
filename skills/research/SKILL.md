---
name: research
description: Compare approaches to a design problem. Use for in-repo precedent, external prior art or a recommendation grounded in existing implementations.
---

# Comparative research

Use [the shared output guide](../../references/output.md). Stay within
the requested scope. For a local pattern, stick to this repo. For outside
examples, link to primary sources near each claim.

Lead with the recommendation and the constraint that drives it.

| Approach and source | How it works | Trade-off | Fit here |
| --- | --- | --- | --- |
| Local outbox · orders.py:48 | Write with the order | Worker lag | Reuses our transaction |

Show meaningful differences, including where the preferred approach
fails. If the evidence is thin, say what would change the recommendation.

Use `vr artifact comparison` for a reusable Deck report.
