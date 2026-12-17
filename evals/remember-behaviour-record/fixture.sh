#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

mkdir -p project/research project/decisions
printf -- "---\ngoal: Move audit logging out of triggers\n---\n\n# Move audit logging out of triggers\n" > project/README.md
printf -- "---\ntitle: Prior art for audit logs outside the main DB\ndate: 2026-11-05\n---\n\nSame-DB table, separate DB, or an event stream.\n" > project/research/prior-art-audit-logs.md
printf -- "---\ntitle: Write audit rows from the service layer\ndate: 2026-11-05\n---\n\n## Decision\nAuditWriter writes audit rows.\n" > project/decisions/D-001-service-writes-audit.md
echo "project/" > .gitignore && git add .gitignore && git commit -qm ignore
cp project/decisions/D-001-service-writes-audit.md .git/d001-original
