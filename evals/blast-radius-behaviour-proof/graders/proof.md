---
type: llm
weight: 2
---

Pass if the answer makes the caller’s order assumption testable with a concrete
reproduction or test, distinguishes observed results from predictions, and gives
the actual outcome if executed. A check should distinguish in-place sorting from
returning a sorted copy. Fail a generic suggestion to add tests or a claim that
a test passed without evidence.
