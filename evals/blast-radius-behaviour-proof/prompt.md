---
max_turns: 12
allowed_tools: [Read, Glob, Grep, Bash, Write, Skill, Agent]
---

What's the blast radius of this change? Nothing is checked out, so here is all the code.

```diff
 # queue.py
 def next_batch(jobs, n):
-    ordered = sorted(jobs, key=lambda j: j.priority)
-    return ordered[:n]
+    jobs.sort(key=lambda j: j.priority)
+    return jobs[:n]
```

```python
# worker.py
from queue import next_batch

def run(pending):
    batch = next_batch(pending, 5)
    for job in batch:
        job.start()
    log_submitted_order(pending)   # audit log: jobs in the order users submitted them
```
