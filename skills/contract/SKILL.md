---
name: contract
description: Show what callers can rely on, what the code assumes and which invariants hold only by convention.
---

# Contract

Use [the shared output guide](../../references/output.md). Name the public
surface and lead with the most consequential gap.

| Kind | Rule | Enforced by | If broken |
| --- | --- | --- | --- |
| Promise | Unique event ID | schema.sql:18 | Duplicate insert fails |
| Assumption | One sender per row | Convention | Duplicate delivery |

Use a short counterexample or test result where it clarifies the guarantee.

Use `vr artifact contract` for a reusable Deck report.
