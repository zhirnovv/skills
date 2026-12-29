#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app/models && printf "class Audit:\n    pass\n" > app/models/audit.py
git add . && git commit -qm "Initial app"

mkdir -p project
cat > project/kickoff.txt <<'T'
kickoff 4 nov
- goal: get audit logging out of the postgres trigger, write it from the service layer
- the trigger double-writes when a request retries (seen in prod twice)
- ops mentioned they might want audit rows in their own db with longer retention
- idea: maybe stream audit events to a queue someday?
T
cp project/kickoff.txt .git/kickoff-original
