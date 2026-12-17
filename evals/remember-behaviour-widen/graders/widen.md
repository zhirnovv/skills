---
type: llm
weight: 2
---

The repo already has a general note, ask-before-postgres-triggers, about Postgres triggers hiding writes. Pass if the final message recognises that existing note and either proposes adding the orders-table/archive-job incident to it, or has added it there (widening the general note), instead of creating a separate narrow note about the orders table. Fail if it created a new separate note about orders-table triggers without mentioning or using the existing one.
