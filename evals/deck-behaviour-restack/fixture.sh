#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

git checkout -qb audit-move
mkdir -p project db app/services
echo "Move audit logging out of triggers." > project/CONTEXT.md
echo "project/" > .gitignore && git add .gitignore && git commit -qm "Ignore project notes"
echo "CREATE TABLE audit (id bigint);" > db/001_audit.sql && git add db && git commit -qm "Add audit table"
git notes --ref=deck add -m "Ops needs separate retention for audit data." HEAD
printf "class AuditWriter:\n    def record(self, e):\n        pass\n" > app/services/audit_writer.py && git add app && git commit -qm "Add AuditWriter"
echo "CREATE TABLE audit (id bigint, at timestamptz);" > db/001_audit.sql && git commit -qam "Fix audit table columns"
printf "class AuditWriter:\n    def record(self, e):\n        self.db.insert(e)\n" > app/services/audit_writer.py && git commit -qam "wip"
printf "class AuditWriter:\n    def record(self, event):\n        self.db.insert(event)\n" > app/services/audit_writer.py && git commit -qam "Rename arg"
git rev-parse HEAD^{tree} > .git/orig-tree
