#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

git checkout -qb audit-move
mkdir -p project/decisions db app/services
printf -- "---\ngoal: Move audit logging out of triggers\n---\n\n# Move audit logging out of triggers\n" > project/README.md
printf -- "---\ntitle: Write audit rows from the service layer\ndate: 2026-11-05\n---\n" > project/decisions/D-001-service-writes-audit.md
printf -- "---\ntitle: Audit rows go to their own database\ndate: 2026-11-05\n---\n" > project/decisions/D-002-audit-own-db.md
echo "project/" > .gitignore && git add .gitignore && git commit -qm "Ignore project notes"
echo "CREATE TABLE audit (id bigint);" > db/001_audit.sql && git add db && git commit -qm "Add audit table

Decision: D-002"
printf "class AuditWriter:\n    def record(self, e):\n        pass\n" > app/services/audit_writer.py && git add app && git commit -qm "Add AuditWriter

Decision: D-001"
echo "CREATE TABLE audit (id bigint, at timestamptz);" > db/001_audit.sql && git commit -qam "Fix audit table columns

Decision: D-002"
printf "class AuditWriter:\n    def record(self, e):\n        self.db.insert(e)\n" > app/services/audit_writer.py && git commit -qam "wip"
printf "class AuditWriter:\n    def record(self, event):\n        self.db.insert(event)\n" > app/services/audit_writer.py && git commit -qam "Rename arg

Decision: D-001"
git rev-parse HEAD^{tree} > .git/orig-tree
