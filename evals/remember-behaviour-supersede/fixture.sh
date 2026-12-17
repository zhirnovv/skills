#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

mkdir -p project/decisions project/specs
printf -- "---\ngoal: Move audit logging out of triggers\n---\n\n# Move audit logging out of triggers\n" > project/README.md
printf -- "---\ntitle: Write audit rows from the service layer\ndate: 2026-11-05\n---\n\n## Decision\nAuditWriter writes audit rows.\n" > project/decisions/D-001-service-writes-audit.md
printf -- "---\ntitle: Keep audit rows in the main database\ndate: 2026-11-05\n---\n\n## Decision\nThe audit table stays in the main DB.\n\n## Why\nSimplest.\n" > project/decisions/D-002-audit-stays-in-main-db.md
printf -- "---\ntitle: AuditWriter service\nimplements: [D-001, D-002]\n---\n\nAuditWriter.record(event) writes to the main DB connection.\n" > project/specs/audit-service.md
echo "project/" > .gitignore && git add .gitignore && git commit -qm ignore
cp project/decisions/D-002-audit-stays-in-main-db.md .git/d002-original
