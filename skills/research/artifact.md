# Choosing where to write audit events

**Recommendation** — keep a local outbox. An audit event must survive a crash after the order commits, and checkout has a latency budget.

| Approach | Main benefit | Cost | Evidence |
| --- | --- | --- | --- |
| Write directly | Immediate visibility | Checkout waits for reporting | Baseline replay |
| Local outbox | Order and event commit together | Reports can lag | Order transaction |

## What could change the choice

If the consumer needs immediate reads, measure its tolerance for lag. Replay the same traffic under both designs before claiming a latency improvement.
