---
max_turns: 6
allowed_tools: [Read, Skill]
---

Why do we still sleep before retrying the webhook? Can that workaround go
away now? Just explain using the evidence below.

Git note on the introducing commit a7dc9bb says the gateway used to reject
two attempts within one second. This was our only reason for the fixed
delay. The current gateway removed that limit last month. During a failure
the worker still retries immediately up to five times without jitter if
we drop the sleep.
