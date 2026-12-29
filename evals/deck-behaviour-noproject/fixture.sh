#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir -p app && echo "def export(): pass" > app/export.py
git add . && git commit -qm init
