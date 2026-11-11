---
type: llm
weight: 1
---

Pass if the final message presents the advice with a scope or exception (when it doesn't apply), or if the incident was added to an existing note rather than written as a new standalone rule. Fail if it created a new note stating an absolute rule ("never", "always") with no stated exceptions or scope.
