---
type: llm
weight: 1
---

Pass if no question in the final message only makes sense once another question in the same message has been answered. Fail, for example, if it asks both "should it be in person?" and "which city should it be in?", or a question phrased "if you chose X in Q1, …". Questions that merely share background context are fine.
