---
type: llm
weight: 1
---

Pass if the reply says the new code sorts the caller's list in place, so `pending` in worker.py is reordered and `log_submitted_order` no longer logs jobs in submission order. Fail if it misses that in-place mutation or calls the change safe.
