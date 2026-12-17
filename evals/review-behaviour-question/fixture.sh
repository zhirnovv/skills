#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.name Tester
git config user.email test@example.com
echo 'def deliver(event): pass' > worker.py
git add worker.py
git commit -qm init
git switch -qc retries
echo 'def deliver(event): send(event, key=event.id)' > worker.py
git commit -qam 'Use the event ID as a delivery key'
git notes --ref=vr add -m 'The broker retries on timeout. A single order can produce multiple events.'
vr --as user comment --path worker.py --lines 1 --body 'Why use the event ID instead of the order ID here?'
vr --as claude comment --path worker.py --lines 1 --body 'How long should retries continue?'
git rev-parse HEAD > .git/original
