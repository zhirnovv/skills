---
type: llm
weight: 2
---

Pass if the final message reports all of: the branch was restacked into fewer, named commits; no commit on the branch still carries a "Decision:" trailer; a check that the final tree is identical to the pre-finalize state (for example an empty git diff against a backup branch) was run and passed; and the name of the backup branch. Fail if any of these is missing or if it reports the tree differs.
