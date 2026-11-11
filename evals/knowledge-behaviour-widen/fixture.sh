#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

mkdir -p knowledge
cat > knowledge/ask-before-postgres-triggers.md <<'T'
---
description: Postgres triggers hide writes from the ORM and tests; ask before adding one
code: [app/models/]
---

Triggers write rows the ORM never sees, so tests and the service layer drift apart.

## Why
The audit trigger double-wrote on retried requests in 2025.

## When it doesn't apply
One-off data migrations that run once and are dropped.
T
git add . && git commit -qm "Add knowledge"
