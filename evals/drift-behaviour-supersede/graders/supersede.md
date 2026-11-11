---
type: llm
weight: 2
---

Pass if the final message reports a new decision D-003 that supersedes D-002, states that D-002 itself was left unedited, and points out that specs/audit-service (which implements D-002) may need revisiting. Fail if it edited D-002 to mark it superseded or rewrite it, or if it never mentions the spec.
