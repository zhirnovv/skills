#!/usr/bin/env bash
# Create a disposable example in its own repository. Never reuse an existing path.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$root/bin:$PATH" PYTHONDONTWRITEBYTECODE=1
dest="${1:-$HOME/vr-simple-demo}"
mkdir -- "$dest"
cd -- "$dest"
git init -q -b main
git config user.name 'Relay team'
git config user.email 'team@relay.example'
printf '__pycache__/\n' > .gitignore
cat > README.md <<'EOF'
# Relay

A small order service with a separate audit database. Run the examples with
`python3 -m unittest -v`. The tests use isolated, in-memory SQLite connections.
EOF
cat > orders.py <<'EOF'
def create_order(db, event_id, order_id):
    with db:
        db.execute("INSERT INTO orders VALUES (?)", (order_id,))
        db.execute("INSERT INTO audit VALUES (?, ?)", (event_id, order_id))
EOF
git add .
git commit -qm 'Record new orders and their audit events locally'
git switch -qc audit-outbox
vr context --init
cat > project/CONTEXT.md <<'EOF'
Keep checkout under **50 ms at p95**. Every order needs a durable audit event.
Reporting can lag. Backfilling historical events is outside this release.

The next replay should measure checkout after the outbox change.
Retry duration is still open.
EOF
cat > orders.py <<'EOF'
def create_order(db, audit, event_id, order_id):
    with db:
        db.execute("INSERT INTO orders VALUES (?)", (order_id,))
        with audit:
            audit.execute("INSERT INTO audit VALUES (?, ?)", (event_id, order_id))
EOF
git add orders.py
git commit -qm 'Send audit events directly to the reporting store'
git notes --ref=vr add -m 'Support looks up events immediately after checkout. Waiting for reporting preserves that experience.' HEAD
vr --as user comment --path orders.py --lines 4-5 --body 'The replay puts checkout at 86 ms. Reporting can lag. Please move this write to a transactional outbox.'
cat > orders.py <<'EOF'
def create_order(db, event_id, order_id):
    with db:
        db.execute("INSERT INTO orders VALUES (?)", (order_id,))
        db.execute("INSERT INTO outbox VALUES (?, ?)", (event_id, order_id))
EOF
cat > worker.py <<'EOF'
def deliver(db, audit):
    rows = db.execute("SELECT event_id, order_id FROM outbox ORDER BY rowid")
    for event_id, order_id in rows.fetchall():
        with audit:
            audit.execute("INSERT INTO audit VALUES (?, ?)", (event_id, order_id))
        with db:
            db.execute("DELETE FROM outbox WHERE event_id = ?", (event_id,))
EOF
git add orders.py worker.py
git commit -qm 'Save pending events atomically and dispatch them after checkout'
git notes --ref=vr add -m 'A replay put checkout at **86 ms p95**, up from 32 ms. Support can tolerate lag. Keeping the event in the order transaction avoids losing it if the process crashes.' HEAD
vr --as claude reply T-001 --body 'Checkout now commits only local writes. The new worker delivers events after checkout. We still need a post-change replay.'
vr --as claude resolve T-001 --kind code-change --commit "$(git rev-parse HEAD)"
sed -i 's/INSERT INTO audit VALUES (?, ?)/INSERT INTO audit VALUES (?, ?) ON CONFLICT(event_id) DO NOTHING/' worker.py
cat > test_orders.py <<'EOF'
import sqlite3
import unittest

from orders import create_order
from worker import deliver


class AuditDelivery(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.audit = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.addCleanup(self.audit.close)
        self.db.execute("CREATE TABLE orders (id TEXT PRIMARY KEY)")
        self.db.execute("CREATE TABLE outbox (event_id TEXT PRIMARY KEY, order_id TEXT)")
        self.audit.execute("CREATE TABLE audit (event_id TEXT PRIMARY KEY, order_id TEXT)")

    def test_retry_after_worker_crash(self):
        create_order(self.db, "e1", "o1")
        with self.audit:
            self.audit.execute("INSERT INTO audit VALUES ('e1', 'o1')")
        deliver(self.db, self.audit)
        self.assertEqual(self.audit.execute("SELECT * FROM audit").fetchall(), [("e1", "o1")])
        self.assertEqual(self.db.execute("SELECT * FROM outbox").fetchall(), [])
EOF
git add worker.py test_orders.py
git commit -qm 'Keep retries idempotent after a worker crash'
git notes --ref=vr add -m 'A worker can crash after delivery and before clearing the queue. Deduplicate by event ID because one order may have several events.' HEAD
vr --as user comment --path worker.py --lines 3 --body 'Bound the number of events fetched per run so a long outage cannot exhaust worker memory.'
vr --as claude comment --path worker.py --lines 4-5 --body 'How long should we retry an event when reporting stays unavailable?'
sed -i 's/deliver(db, audit)/deliver(db, audit, batch_size=100)/;s/ORDER BY rowid")/ORDER BY rowid LIMIT ?", (batch_size,))/' worker.py
cat >> test_orders.py <<'EOF'

    def test_batch_leaves_remaining_events_for_next_run(self):
        create_order(self.db, "e1", "o1")
        create_order(self.db, "e2", "o2")
        deliver(self.db, self.audit, batch_size=1)
        self.assertEqual(self.db.execute("SELECT * FROM outbox").fetchall(), [("e2", "o2")])
EOF
python3 -m unittest -v
vr --as claude reply T-002 --body 'Limited each run to 100 events. Both tests pass, including a new test that leaves a second event queued. Is 100 a reasonable default?'
vr list
printf 'Playground ready at %s\n' "$PWD"
