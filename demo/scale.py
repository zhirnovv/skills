#!/usr/bin/env python3
"""Grow a demo/seed.sh repository with a linked stack and parallel worktrees.

Usage: python3 demo/scale.py /path/to/seeded-repo /new/worktrees-directory
Only the new worktrees receive file edits. Git refs and Deck marks are shared.
"""
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from textwrap import dedent

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from deck import anchor, gitx, store, viewed
from deck.context import save as save_context
from documents import seed_documents

if len(sys.argv) != 3:
    sys.exit(__doc__)
source, root = (Path(s).resolve() for s in sys.argv[1:])
if root.is_relative_to(source):
    sys.exit("Pick an empty destination outside the seed repo.")
wt = source
team = ["Rin Mori", "Owen Park", "Anika Rao", "Maya Chen", "Tomas Silva", "Lucía Soto"]
# The demo's calendar spans several weeks. No machine-wide Git settings change.
today = datetime.now(timezone.utc).replace(microsecond=0)
tick = 0


def git(*args, at=None, agent=None):
    person = team[(tick // 3 + tick % 2) % len(team)]
    if agent:
        person = agent + " replay agent"
    stamp = (at or today - timedelta(days=40) + timedelta(hours=tick * 4)).isoformat()
    env = os.environ.copy()
    for who in ("GIT_AUTHOR_", "GIT_COMMITTER_"):
        env.update({who+"DATE": stamp, who+"NAME": person,
                    who+"EMAIL": person.split()[0].lower()+"@relay.example"})
    return subprocess.check_output(["git", *args], cwd=wt, text=True, env=env).strip()


if (git("log", "-1", "--format=%s", "main") != "Record new orders and their audit events locally"
        or git("branch", "--list", "relay/*") or git("tag", "-l", "relay-*")):
    sys.exit("Expected a fresh Relay demo. No existing stack will be replaced.")
root.mkdir()
git("worktree", "add", "-q", "--detach", str(root/"rollout"), "main")
wt = root / "rollout"
stack = []
sides = []


def text(path):
    return (wt/path).read_text()


def put(path, data):
    dest = wt/path
    dest.parent.mkdir(exist_ok=True, parents=True)
    dest.write_text(dedent(data).strip("\n")+"\n")


def dump(value):
    return json.dumps(value, indent=2, ensure_ascii=False)


def change(title, files, why="", body=""):
    global tick
    tick += 1
    for path, data in files.items():
        if data is None:
            (wt/path).unlink()
        else:
            put(path, data)
    git("add", "-A")
    git("commit", "-qm", title, *(["-m", body] if body else []))
    if why:
        git("notes", "--ref=deck", "add", "-m", why)


def layer(name, goal):
    branch = f"relay/{len(stack)+1:02}-{name}"
    stack.append((name, branch, goal))
    git("switch", "-qc", branch)


def fork(name, goal):
    branch = "relay/"+name
    sides.append((name.split("/")[-1], branch, goal))
    git("switch", "-qc", branch)


def join(title):
    topic = git("branch", "--show-current")
    git("switch", "-q", stack[-1][1])
    git("merge", "--no-ff", "-qm", title, topic)


def suite(name, code):
    return f"tests/test_{name}.py", "import unittest\n\n"+dedent(code).strip()+"\n"


layer("storage", "Migrate existing orders without pausing checkout. SQLite remains the source of truth.")
change("Keep test databases and local replay output out of Git",
       {".gitignore": text(".gitignore")+"*.sqlite3\n.replay/\n.coverage\n"})
change("Open a fresh test database for each delivery scenario", {
    "tests/__init__.py": '"""Relay regression suite."""',
    "relay/__init__.py": '"""Capture and deliver checkout events."""',
    "relay/storage.py": '''
        import sqlite3
        from pathlib import Path

        MIGRATIONS = Path(__file__).parent / "sql"


        def connect(path=":memory:"):
            db = sqlite3.connect(path)
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys = ON")
            for step in sorted(MIGRATIONS.glob("*.sql")):
                db.executescript(step.read_text())
            return db
    '''}, "The replay harness must never read the developer's checkout database.")
tables = {
    "orders": ("Keep order ownership in the primary database", "id TEXT PRIMARY KEY,\n    tenant TEXT NOT NULL DEFAULT 'demo'"),
    "outbox": ("Queue event payloads beside the order", "event_id TEXT PRIMARY KEY,\n    order_id TEXT REFERENCES orders(id),\n    topic TEXT NOT NULL,\n    payload TEXT NOT NULL,\n    created INTEGER NOT NULL,\n    due INTEGER NOT NULL,\n    attempts INTEGER NOT NULL DEFAULT 0"),
    "receipts": ("Persist the first acknowledgement for each delivery", "event_id TEXT PRIMARY KEY,\n    received INTEGER NOT NULL,\n    status INTEGER NOT NULL"),
    "failures": ("Keep a reason and timestamp for failed attempts", "event_id TEXT NOT NULL,\n    observed INTEGER NOT NULL,\n    status INTEGER NOT NULL,\n    PRIMARY KEY (event_id, observed)"),
    "leases": ("Record worker ownership independently from order writes", "event_id TEXT PRIMARY KEY,\n    owner TEXT NOT NULL,\n    expires INTEGER NOT NULL"),
    "checkpoints": ("Store the high water mark of each import", "source TEXT PRIMARY KEY,\n    position INTEGER NOT NULL"),
}
for i,(name,(title,cols)) in enumerate(tables.items(),1):
    change(title, {f"relay/sql/{i:03}_{name}.sql":f"CREATE TABLE IF NOT EXISTS {name} (\n    {cols}\n);"})
change("Index due events in delivery order", {"relay/sql/007_due.sql":
       "CREATE INDEX IF NOT EXISTS ready ON outbox(due, created, event_id);"},
       "Scanning the full queue during a reporting outage starved the writer on the shared disk.")
change("Look up all events associated with a support ticket", {"relay/sql/008_by_order.sql":
       "CREATE INDEX IF NOT EXISTS by_order ON outbox(order_id, created);"})
change("Make the schema safe to apply twice", dict([suite("storage",'''
    import tempfile
    from relay.storage import connect

    class Storage(unittest.TestCase):
        def test_reopen(self):
            with tempfile.TemporaryDirectory() as tmp:
                path = tmp + "/shop.sqlite3"
                db = connect(path)
                db.execute("INSERT INTO orders(id) VALUES ('X')")
                db.commit()
                db.close()
                db = connect(path)
                self.assertEqual(db.execute("SELECT id FROM orders").fetchone()[0], "X")
                db.close()
''')]))
git("tag","relay-schema-v1")
layer("contracts","Accept versioned events from checkout, fulfillment and returns. Keep old consumers forward compatible.")
change("Validate required fields at the event boundary", {"relay/contracts.py": '''
    import json
    from functools import lru_cache
    from pathlib import Path

    ROOT = Path(__file__).parent / "contracts"


    @lru_cache
    def schema(topic):
        if not all(part.isidentifier() for part in topic.split(".")):
            raise ValueError(topic)
        path = ROOT / (topic + ".json")
        if not path.exists():
            raise ValueError(f"Unknown topic {topic}")
        return json.loads(path.read_text())


    def validate(topic, payload):
        required = schema(topic)["required"]
        missing = [k for k in required if k not in payload]
        if missing:
            raise ValueError(", ".join(missing))
        return payload
'''}, "A consumer may lag by one release. Require known fields and preserve unknown fields across replay.")
events = [
 ("order.created","customer_id","cu_702","Include a customer reference in checkout events"),
 ("order.confirmed","currency","JPY","Report the currency used at confirmation"),
 ("order.cancelled","reason","stockout","Distinguish stockouts from customer cancellations"),
 ("payment.authorized","amount_minor",8500,"Express payment holds in minor units"),
 ("payment.captured","capture_id","cap_13","Correlate captures with processor settlement"),
 ("payment.declined","decline_code","expired","Retain the decline category without card details"),
 ("payment.refunded","refund_id","ref_04","Allow several partial refunds on an order"),
 ("invoice.issued","invoice_no","JP-0041","Publish the accounting invoice number"),
 ("invoice.voided","void_reason","correction","Tell correction invoices apart from duplicate charges"),
 ("shipment.packed","warehouse","HND","Record the warehouse chosen at packing time"),
 ("shipment.dispatched","carrier","rail","Advertise the last mile carrier"),
 ("shipment.delivered","proof_id","pf_515","Reference proof of delivery without attaching images"),
 ("return.requested","sku","cup-12","Identify the line item in return requests"),
 ("return.received","inspection","intact","Forward the inspection outcome to returns"),
 ("inventory.reserved","units",2,"Record units held while the payment is pending"),
 ("inventory.released","reservation_id","rs_08","Link inventory releases back to the reservation"),
 ("support.escalated","queue","priority","Route escalated orders to the correct support queue"),
 ("subscription.renewed","period_days",30,"Include the billing period on renewal"),
]
change("Discover contract examples as executable fixtures", dict([suite("examples",'''
    import json
    from pathlib import Path
    from relay.contracts import validate

    class Examples(unittest.TestCase):
        def test_events(self):
            for file in Path(__file__).with_name("examples").glob("*.json"):
                with self.subTest(topic=file.stem):
                    sample = json.loads(file.read_text())
                    validate(file.stem, sample)
                    with self.assertRaises(ValueError):
                        validate(file.stem, {})
''')]))
for i,(topic,key,value,title) in enumerate(events):
    if i==9:
        fork("feature/fulfillment", "Bring warehouse partners onto the event envelope. Shipment and return records travel together.")
    if i==14:
        join("Merge shipment and return contracts after the warehouse pilot")
    desc = {"$schema":"https://json-schema.org/draft/2020-12/schema","title":topic,"type":"object",
            "required":["order_id",key],"properties":{"order_id":{"type":"string"},key:{"type":"string" if isinstance(value,str) else "integer"}}}
    change(title,{f"relay/contracts/{topic}.json":dump(desc)})
    change(f"Cover {topic} with a {key.replace('_',' ')} example",
           {f"tests/examples/{topic}.json":dump({"order_id":f"ord_{172+i}",key:value,"v":1})})
change("Keep cardholder fields out of payment fixtures",dict([suite("redaction",'''
    from pathlib import Path

    class Privacy(unittest.TestCase):
        def test_payments(self):
            for example in Path(__file__).with_name("examples").glob("payment.*.json"):
                self.assertNotIn("card_number", example.read_text())
''')]),"Production captures can include sensitive fields. The contract fixtures use invented values only.")

layer("checkout","Commit the event and order atomically. The checkout latency budget is 50 ms at p95.")
change("Move the synchronous checkout implementation under the legacy package",
       {"relay/legacy/orders.py":text("orders.py"),"orders.py":None})
change("Build a stable JSON envelope for downstream consumers",{"relay/envelope.py":'''
    import json
    from .contracts import validate


    def encode(topic, payload):
        validate(topic, payload)
        return json.dumps(payload, separators=(",", ":"), sort_keys=True)
'''}, "Replaying a record should produce identical payload bytes even when input keys arrive in a different order.")
change("Add an outbox insert that participates in the caller's transaction",{"relay/publish.py":'''
    from .envelope import encode


    def enqueue(db, key, topic, payload, now):
        db.execute(
            "INSERT INTO outbox(event_id, order_id, topic, payload, created, due) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (key, payload["order_id"], topic, encode(topic, payload), now, now),
        )
'''})
change("Stop calling reporting from inside checkout",{"relay/checkout.py":'''
    from .publish import enqueue


    def create_order(db, order_id, customer_id, now):
        with db:
            db.execute("INSERT INTO orders(id) VALUES (?)", (order_id,))
            payload = {"order_id": order_id, "customer_id": customer_id}
            enqueue(db, f"{order_id}:created", "order.created", payload, now)
'''}, "Replay measured **86 ms p95** with a synchronous reporting call. Support accepts a delay if the event survives a crash. The local transaction keeps checkout inside its 50 ms budget.",
"Keep a durable event beside every committed order. Reporting catches up independently.")
change("Share a deterministic clock and a seeded order across worker tests",{"tests/base.py":'''
    import unittest
    from relay.checkout import create_order
    from relay.storage import connect


    class OrderCase(unittest.TestCase):
        now = 1732203000
        key = "a12:created"

        def setUp(self):
            self.db = connect()
            self.addCleanup(self.db.close)
            create_order(self.db, "a12", "cu_702", self.now)

        def count(self, table):
            return self.db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
'''})
change("Prove that duplicate orders cannot leave a second event", {"tests/test_checkout.py":'''
    import sqlite3
    from relay.checkout import create_order
    from tests.base import OrderCase


    class Checkout(OrderCase):
        def test_repeated_key(self):
            with self.assertRaises(sqlite3.IntegrityError):
                create_order(self.db, "a12", "cu_702", self.now)
            self.assertEqual(self.count("outbox"), 1)
'''})
change("Document the rolling upgrade order", {"docs/deploy.md":'''
    # Checkout migration

    Apply the schema first. Deploy readers before enabling new writers.
    Drain the old reporting queue before removing the legacy path.
    Keep receipts for seven days after the last retry.
'''})
change("Replace the direct reporting quick start",{"README.md":'''
    # Relay

    Checkout stores an order and a durable event in the same SQLite transaction.
    The dispatcher delivers that event to reporting asynchronously.

    Run the offline suite with `python3 -m unittest discover`.
    See [the rollout guide](docs/deploy.md) before changing delivery policy.
'''})
git("tag","relay-checkout-rc1")
layer("delivery","Make retries safe during a long outage. Confirm whether receipts need seven days of retention.")
change("Read due rows in bounded batches",{"relay/batch.py":'''
    def due(db, now, limit=100):
        return db.execute(
            "SELECT * FROM outbox WHERE due <= ? "
            "ORDER BY due, created, event_id LIMIT ?",
            (now, limit),
        ).fetchall()
'''}, "Fetching the entire backlog exhausted worker memory during a simulated two-hour outage.")
change("Refuse negative batch sizes before reaching SQLite",{"relay/batch.py":text("relay/batch.py").replace('    return db.execute','    if not 1 <= limit <= 1000:\n        raise ValueError("batch size outside 1..1000")\n    return db.execute')}, "SQLite treats a negative LIMIT as unbounded. Zero would make a broken worker appear idle.")
change("Back off failed attempts exponentially", {"relay/retry.py":'''
    def delay(attempt):
        return min(3600, 5 * 2 ** min(attempt, 10))


    def retry(db, row, status, now):
        db.execute("INSERT INTO failures VALUES (?, ?, ?)", (row["event_id"], now, status))
        db.execute(
            "UPDATE outbox SET attempts = attempts + 1, due = ? WHERE event_id = ?",
            (now + delay(row["attempts"]), row["event_id"]),
        )
'''}, "Cap the delay at one hour so an overnight outage cannot silence deliveries for days.")
change("Keep the first receipt when an acknowledgement is repeated",{"relay/receipts.py":'''
    def acknowledge(db, row, status, now):
        db.execute(
            "INSERT INTO receipts VALUES (?, ?, ?) ON CONFLICT(event_id) DO NOTHING",
            (row["event_id"], now, status),
        )
        db.execute("DELETE FROM outbox WHERE event_id = ?", (row["event_id"],))
'''}, "A worker can crash between sending and clearing the queue. The recipient deduplicates on event ID, since one order can produce multiple events.")
change("Dispatch each event outside the write transaction",{"relay/dispatch.py":'''
    from .batch import due
    from .receipts import acknowledge
    from .retry import retry


    def drain(db, send, now, limit=100):
        rows = due(db, now, limit)
        for row in rows:
            status = send(row["event_id"], row["payload"])
            with db:
                if 200 <= status < 300:
                    acknowledge(db, row, status, now)
                else:
                    retry(db, row, status, now)
        return len(rows)
'''}, "A slow network call must never hold the checkout writer lock.")
for name, title, first, checks in [
    ("receipt","Exercise acknowledgement on a 204 response","204",("receipts",1)),
    ("backoff","Leave failed events available after a server error","503",("outbox",1)),
    ("timeout","Remember request timeouts for the incident timeline","408",("failures",1)),
    ("quota","Avoid marking throttled requests as delivered","429",("receipts",0)),
    ("accepted","Clear the queue when the sink accepts responsibility","202",("outbox",0)),
]:
    change(title,{f"tests/delivery/test_{name}.py":f'''
        from relay.dispatch import drain
        from tests.base import OrderCase


        class Delivery(OrderCase):
            def test_{name}(self):
                drain(self.db, lambda key, body: {first}, self.now)
                self.assertEqual(self.count("{checks[0]}"), {checks[1]})
    ''',**({"tests/delivery/__init__.py":'"""Dispatcher scenarios."""'} if name=="receipt" else {})})
change("Check both sides of the batch limit", {"tests/test_batch.py":'''
    from relay.batch import due
    from tests.base import OrderCase


    class Batches(OrderCase):
        def test_bounds(self):
            for limit in (0, -1, 1001):
                with self.assertRaises(ValueError):
                    due(self.db, self.now, limit)
            self.assertEqual(len(due(self.db, self.now, 1)), 1)
'''})
change("Test retry timing without sleeping",dict([suite("clock",'''
    from relay.retry import delay

    class Clock(unittest.TestCase):
        def test_schedule(self):
            self.assertEqual([delay(n) for n in range(4)], [5, 10, 20, 40])
            self.assertEqual(delay(99), 3600)
''')]))

layer("recovery","Separate bad payloads from transient failures. Operators must be able to replay one event without duplicating delivery.")
focus = "Quarantine permanent failures without blocking the rest of the batch"
recovery = {
    "relay/sql/009_quarantine.sql":'''
        CREATE TABLE IF NOT EXISTS quarantine (
            event_id TEXT PRIMARY KEY,
            order_id TEXT NOT NULL,
            topic TEXT NOT NULL,
            payload TEXT NOT NULL,
            created INTEGER NOT NULL,
            status INTEGER NOT NULL,
            failed_at INTEGER NOT NULL
        );
    ''',
    "relay/sql/010_failed_at.sql":"CREATE INDEX IF NOT EXISTS oldest_failure ON quarantine(failed_at, event_id);",
    "relay/recovery/__init__.py":'"""Permanent delivery failures and manual redelivery."""',
    "relay/recovery/policy.py":'''
        RETRYABLE = {408, 425, 429}
        MAX_ATTEMPTS = 8


        def permanent(status, attempts):
            if attempts + 1 >= MAX_ATTEMPTS:
                return True
            if status in RETRYABLE:
                return False
            return 400 <= status < 500
    ''',
    "relay/recovery/park.py":'''
        def quarantine(db, row, status, now):
            key = row["event_id"]
            db.execute(
                "INSERT INTO quarantine VALUES (?, ?, ?, ?, ?, ?, ?)",
                (key, row["order_id"], row["topic"], row["payload"],
                 row["created"], status, now),
            )
            db.execute("DELETE FROM outbox WHERE event_id = ?", (key,))
    ''',
    "relay/recovery/replay.py":'''
        def replay(db, key, now):
            """Return one parked delivery to the queue."""
            with db:
                result = db.execute(
                    "INSERT INTO outbox(event_id, order_id, topic, payload, created, due) "
                    "SELECT event_id, order_id, topic, payload, created, ? "
                    "FROM quarantine WHERE event_id = ?",
                    (now, key),
                )
                if result.rowcount:
                    db.execute("DELETE FROM quarantine WHERE event_id = ?", (key,))
                return result.rowcount
    ''',
    "relay/recovery/inspect.py":'''
        def oldest(db, limit=20):
            return db.execute(
                "SELECT event_id, status, failed_at FROM quarantine "
                "ORDER BY failed_at, event_id LIMIT ?", (limit,)
            ).fetchall()
    ''',
    "relay/dispatch.py":text("relay/dispatch.py").replace('from .retry', 'from .recovery.park import quarantine\nfrom .recovery.policy import permanent\nfrom .retry').replace('            else:', '            elif permanent(status, row["attempts"]):\n                quarantine(db, row, status, now)\n            else:'),
    "tests/recovery/__init__.py":'"""Replay and quarantine coverage."""',
    "tests/recovery/test_replay.py":'''
        from relay.dispatch import drain
        from relay.recovery.replay import replay
        from tests.base import OrderCase


        class Replay(OrderCase):
            def test_replay_once(self):
                drain(self.db, lambda key, body: 422, self.now)
                self.assertEqual(self.count("quarantine"), 1)
                self.assertEqual(replay(self.db, self.key, self.now + 30), 1)
                self.assertEqual(replay(self.db, self.key, self.now + 31), 0)
                self.assertEqual(self.count("outbox"), 1)
    ''',
    "docs/recovery.md":'''
        # Recovering a delivery

        1. Confirm the recipient has fixed its schema.
        2. Inspect the parked event by ID. Keep the payload out of the ticket.
        3. Requeue one event and wait for a receipt before releasing the rest.

        Replaying a missing event leaves the queue unchanged.
    ''',
    "docs/deploy.md":text("docs/deploy.md")+"\nCreate quarantine storage before upgrading dispatchers.\n",
    "ops/queries/parked.sql":"SELECT status, count(*) AS events FROM quarantine GROUP BY status;",
    "ops/queries/stuck.sql":"SELECT topic, min(failed_at) AS oldest FROM quarantine GROUP BY topic;",
    "ops/alerts/quarantine.json":dump({"metric":"parked","window":"15m","threshold":12,"team":"delivery"}),
    "README.md":text("README.md")+"\n[Recover a parked event](docs/recovery.md) after a failed delivery.\n",
}
for code, expected in [(400,True),(408,False),(409,True),(422,True),(429,False),(502,False)]:
    recovery[f"tests/recovery/test_http_{code}.py"]=f'''
        import unittest
        from relay.recovery.policy import permanent


        class Policy(unittest.TestCase):
            def test_first_attempt(self):
                self.assertIs(permanent({code}, 0), {expected})
    '''
change(focus,recovery,"""The pilot spent **62% of worker time** retrying invalid payloads. A malformed record must leave the hot queue. Keep its original ID so a manual replay stays safe.

We considered dropping every 4xx. That would lose valid orders during rate limiting, so 408, 425 and 429 stay on the retry path.""",
"""Classify the response before scheduling another attempt. Store parked events
and remove them from the outbox within one transaction.

The support workflow can inspect a failure without exposing its payload.
Replay uses the same event key, including after a partial outage.""")
focus_sha=git("rev-parse","HEAD")
change("Bound the quarantine inspector independently of worker batches",{"relay/recovery/inspect.py":text("relay/recovery/inspect.py").replace("    return db.",'    limit = max(1, min(limit, 200))\n    return db.')})
change("Verify that the attempt ceiling includes the first delivery",dict([suite("exhausted",'''
    from relay.recovery.policy import permanent, MAX_ATTEMPTS

    class RetryBudget(unittest.TestCase):
        def test_exhaustion(self):
            self.assertTrue(permanent(503, MAX_ATTEMPTS - 1))
            self.assertFalse(permanent(503, MAX_ATTEMPTS - 2))
''')]))
change("Publish a read-only command for the support desk",{"relay/inspect.py":'''
    import argparse
    from .storage import connect
    from .recovery.inspect import oldest


    def main():
        parser = argparse.ArgumentParser()
        parser.add_argument("database")
        parser.add_argument("--limit", type=int, default=20)
        args = parser.parse_args()
        db = connect(args.database)
        try:
            for row in oldest(db, args.limit):
                print(row["event_id"], row["status"], row["failed_at"])
        finally:
            db.close()


    if __name__ == "__main__":
        main()
'''})
change("Open support snapshots without running migrations", {"relay/inspect.py":text("relay/inspect.py").replace("from .storage import connect","import sqlite3\nfrom pathlib import Path").replace("    db = connect(args.database)",'    uri = Path(args.database).resolve().as_uri()\n    db = sqlite3.connect(uri + "?mode=ro", uri=True)\n    db.row_factory = sqlite3.Row')},
"Support receives a point-in-time copy. Running the normal initializer would modify evidence during an investigation.")
git("tag","relay-recovery-preview")
layer("telemetry","Measure queue age and recovery time. Keep customer data out of labels and alert examples.")
change("Collect lightweight gauges without a metrics server",{"relay/metrics.py":'''
    from pathlib import Path

    QUERIES = Path(__file__).parent.parent / "ops" / "metrics"


    def gauges(db, now):
        for path in sorted(QUERIES.glob("*.sql")):
            sql = path.read_text()
            value = db.execute(sql, {"now": now}).fetchone()[0]
            yield path.stem, value or 0
'''}, "Operators need a local snapshot during outages when the monitoring service may also be unavailable.")
metrics = [
    ("queue_depth","count(*) FROM outbox","events",1000,"Page only on sustained queue growth"),
    ("oldest_age",":now - min(created) FROM outbox","seconds",120,"Measure time since the oldest undelivered checkout"),
    ("ready","count(*) FROM outbox WHERE due <= :now","events",300,"Exclude deferred rows from available work"),
    ("waiting","count(*) FROM outbox WHERE due > :now","events",800,"Separate scheduled retries from active backlog"),
    ("retried","count(*) FROM outbox WHERE attempts > 0","events",150,"Track orders that needed another attempt"),
    ("in_flight","count(*) FROM leases WHERE expires > :now","workers",64,"Detect runaway lease creation"),
    ("abandoned","count(*) FROM leases WHERE expires <= :now","events",10,"Surface expired worker leases"),
    ("rejected","count(*) FROM failures WHERE status BETWEEN 400 AND 499","events",180,"Distinguish bad requests from server errors"),
    ("throttles","count(*) FROM failures WHERE status = 429 AND observed > :now - 300","events",60,"Count throttles over the last five minutes"),
    ("server_errors","count(*) FROM failures WHERE status >= 500 AND observed > :now - 300","events",40,"Detect failing reporting connections"),
    ("parked","count(*) FROM quarantine","events",12,"Expose quarantine size to the incident lead"),
    ("recovery_age",":now - min(failed_at) FROM quarantine","seconds",86400,"Warn about parked events older than one day"),
    ("receipt_gap",":now - max(received) FROM receipts","seconds",600,"Watch for long gaps between acknowledgements"),
    ("largest_batch","max(n) FROM (SELECT count(*) AS n FROM receipts GROUP BY received)","events",500,"Flag unexpected delivery bursts"),
]
for i,(key,sql,unit,threshold,title) in enumerate(metrics):
    if i==5:
        fork("ops/lease-watch","Catch stranded leases when a worker is evicted. Compare active owners with available capacity.")
    if i==7:
        join("Merge worker lease gauges into the on-call dashboard")
    change(title, {f"ops/metrics/{key}.sql":"SELECT "+sql+";"})
    change(f"Set the {key.replace('_',' ')} warning at {threshold} {unit}",
           {f"ops/panels/{key}.json":dump({"name":key,"unit":unit,"warning":threshold,"sustain_minutes":5 if unit=="seconds" else 15,"query":f"metrics/{key}.sql"})},
           f"Pilot baseline for **{key.replace('_',' ')}** is {threshold//4} {unit}. Leave room for the evening peak." if i%4==0 else "")
change("Run all dashboard queries against a real checkout",{"tests/test_metrics.py":'''
    from relay.metrics import gauges
    from tests.base import OrderCase


    class Dashboard(OrderCase):
        def test_age(self):
            values = dict(gauges(self.db, self.now + 42))
            self.assertEqual(values["oldest_age"], 42)
            self.assertEqual(values["ready"], 1)
            self.assertEqual(values["parked"], 0)
'''})
layer("routing","Split partner subscriptions by topic. Keep routing disabled until the partner signs off.")
change("Discover partner subscriptions from the deployment manifest",{"relay/routes.py":'''
    import json
    from pathlib import Path


    def recipients(topic, directory=None):
        root = directory or Path(__file__).parent / "partners"
        for path in sorted(root.glob("*.json")):
            partner = json.loads(path.read_text())
            if partner["enabled"] and topic in partner["topics"]:
                yield partner["id"]
'''})
partners = [
 ("ledger",[3,4,6,7,8],"Reconcile partial refunds with the settlement ledger"),
 ("warehouse",[0,1,2,14,15],"Release warehouse reservations after a cancellation"),
 ("dispatch",[9,10,11],"Track the handoff from packing to the carrier"),
 ("support",[0,2,5,12,16],"Give support a timeline without processor details"),
 ("returns",[11,12,13],"Notify returns after proof of delivery arrives"),
 ("billing",[4,6,7,8,17],"Route invoice corrections to billing"),
 ("loyalty",[4,6,13],"Reverse loyalty points on inspection and refund"),
 ("mail",[1,2,10,11],"Enable shipment notices for subscribed customers"),
 ("renewals",[5,17],"Handle declined subscription renewals separately"),
 ("analytics",[0,1,2,4,11,13],"Build a daily conversion funnel from order events"),
 ("catalog",[14,15,13],"Refresh stock counters after inspection"),
 ("fraud",[3,4,5,6],"Send authorization outcomes to the risk queue"),
]
for i,(name,ids,title) in enumerate(partners):
    topics=[events[k][0] for k in ids]
    change(title,{f"relay/partners/{name}.json":dump({"id":name,"topics":topics,"enabled":i<7,"timeout_ms":750+250*(i%3)})})
    if i<7:
        change(f"Check the {name} subscription against a {topics[0]} example",
               {f"tests/routing/test_{name}.py":f'''
                    import unittest
                    from relay.routes import recipients


                    class Subscription(unittest.TestCase):
                        def test_match(self):
                            self.assertIn("{name}", recipients("{topics[0]}"))
                            self.assertNotIn("{name}", recipients("unknown"))
               ''',**({"tests/routing/__init__.py":'"""Partner integration contracts."""'} if i==0 else {})})
change("Block unknown event names in the partner manifests",dict([suite("manifest",'''
    import json
    from relay.contracts import ROOT, schema

    class Manifests(unittest.TestCase):
        def test_topics(self):
            for path in ROOT.with_name("partners").glob("*.json"):
                for topic in json.loads(path.read_text())["topics"]:
                    self.assertEqual(topic, schema(topic)["title"])
''')]), "A typo in a subscription silently drops every matching event. Check disabled partners before rollout too.")
layer("canary","Keep the canary below 5% in each region. Pause promotion if the oldest event is over two minutes old.")
change("Assign a stable canary cohort by tenant", {"relay/canary.py":'''
    from hashlib import sha256


    def enrolled(tenant, percent):
        seed = sha256(tenant.encode()).digest()[:4]
        return int.from_bytes(seed, "big") % 100 < percent
'''}, "Randomly sampling requests split one tenant across both delivery paths. A stable cohort makes rollback predictable.")
change("Check the endpoints of the enrollment range",dict([suite("canary",'''
    from relay.canary import enrolled

    class Cohort(unittest.TestCase):
        def test_extremes(self):
            self.assertTrue(enrolled("paper-crane", 100))
            self.assertFalse(enrolled("paper-crane", 0))
''')]))
for i,(city,region,zone) in enumerate([
    ("Tokyo","ap-northeast-1","Asia/Tokyo"),("Sydney","ap-southeast-2","Australia/Sydney"),
    ("Singapore","ap-southeast-1","Asia/Singapore"),("Mumbai","ap-south-1","Asia/Kolkata"),
    ("Dublin","eu-west-1","Europe/Dublin"),("Frankfurt","eu-central-1","Europe/Berlin"),
    ("Montréal","ca-central-1","America/Toronto"),("Virginia","us-east-1","America/New_York"),
    ("Oregon","us-west-2","America/Los_Angeles"),("São Paulo","sa-east-1","America/Sao_Paulo")]):
    change(("Start a limited pilot in " if i<3 else "Prepare a disabled cohort for ")+city,
           {f"deploy/regions/{region}.toml":f'''region = "{region}"
timezone = "{zone}"
cohort_percent = {5-i*2 if i<3 else 0}
workers = {2+(i%4)}
batch_size = {100 if i<4 else 50}
pause_after_seconds = 120
'''})
change("Reject regional cohorts above the pilot cap",dict([suite("regions",'''
    import tomllib
    from pathlib import Path

    class Regions(unittest.TestCase):
        def test_limits(self):
            for path in Path("deploy/regions").glob("*.toml"):
                policy = tomllib.loads(path.read_text())
                self.assertLessEqual(policy["cohort_percent"], 5)
                self.assertEqual(path.stem, policy["region"])
''')]))
git("tag","relay-pilot-rc2")
layer("rollout","Decide whether to expand the pilot. Replay evidence and an agreed retry window are still outstanding.")
fork("ops/runbooks","Exercise handoffs between on-call and customer support. Capture the stop conditions for the pilot.")
for file,title,condition,action,check in [
    ("backlog","Drain a backlog after a regional outage","oldest_age exceeds 120 seconds","Pause enrollment and process the oldest rows in batches of 50.","The oldest timestamp advances for three consecutive scrapes."),
    ("throttle","Respond to partner throttling","429s rise for five minutes","Reduce concurrency before changing the batch size.","The retry queue falls while successful receipts increase."),
    ("replay","Replay a corrected payload","a partner accepts a new contract","Replay one quarantined event using its original key.","Exactly one receipt exists and the parked row is gone."),
    ("rollback","Revert a cohort without dropping pending work","checkout p95 exceeds 50 ms","Set the cohort to zero and let existing workers drain.","Confirm the queue is empty before stopping any dispatchers."),
    ("privacy","Export incident evidence for support","a ticket needs a delivery timeline","Export timestamps, event IDs and status codes only.","No customer identifier or raw payload is present."),
    ("leases","Reclaim abandoned leases after a worker restart","an owner disappears mid-batch","Wait until its lease expires and check for a matching receipt.","Only one active owner remains for the event."),
]:
    change(title,{f"docs/on-call/{file}.md":f"# {title}\n\nWhen {condition}, page the delivery owner.\n\n{action}\n\n## Verification\n\n{check}"})
join("Merge incident procedures before the pilot handoff")
change("Freeze expansion when a regional signal crosses its limit",{"relay/gate.py":'''
    def blockers(p95_ms, oldest_age, parked):
        if p95_ms > 50:
            yield "checkout latency"
        if oldest_age > 120:
            yield "queue age"
        if parked > 12:
            yield "quarantine"
'''}, "An empty queue can hide a failing writer. Require both latency and delivery health before expanding the pilot.")
change("Compare replay measurements across the three active regions",{"ops/replay.csv":
       "region,requests,p95_ms,oldest_age,parked\nap-northeast-1,10000,39,18,0\nap-southeast-2,8000,42,48,1\nap-southeast-1,12000,48,153,4"})
change("Print the release decision for each replay sample",{"relay/report.py":'''
    import csv
    from pathlib import Path
    from .gate import blockers


    def report(source):
        for row in csv.DictReader(source):
            issues = blockers(int(row["p95_ms"]), int(row["oldest_age"]), int(row["parked"]))
            yield row["region"], list(issues)


    if __name__ == "__main__":
        with Path("ops/replay.csv").open() as source:
            for region, issues in report(source):
                print(region, ", ".join(issues) or "ready")
'''})
change("Exercise all release blockers together",dict([suite("gate",'''
    from relay.gate import blockers

    class Gate(unittest.TestCase):
        def test_limits(self):
            self.assertEqual(list(blockers(50, 120, 12)), [])
            self.assertEqual(len(list(blockers(51, 121, 13))), 3)
''')]))
change("Document why Singapore is still paused",{"docs/pilot.md":'''
    # Pilot handoff

    Tokyo and Sydney are within budget. Singapore reached 153 seconds of lag
    during the last replay. Keep its cohort at 1% until the carrier recovers.

    Run `python3 -m relay.report` to inspect the latest sample.
'''}, "Checkout stayed under 50 ms in every region, but Singapore exceeded the 120 second delivery budget. Expanding now would conceal the partner backlog.")
print(f"Built {tick} changes and {len(stack)} stack layers", flush=True)

# Parallel work that has not been merged into the release.
tip = stack[-1][1]
branches = [
    ("fix/clock-skew",3,"Stop fast clocks from skipping deferred events",
     "relay/clock.py","def elapsed(start, now):\n    return max(0, now - start)",
     "Replica clocks were 800 ms apart during the replay. Clamp negative durations in the operator view."),
    ("experiment/jitter",3,"Spread retries across a deterministic time window",
     "relay/jitter.py",'''from zlib import crc32


def jitter(key, ceiling):
    return crc32(key.encode()) % (ceiling + 1)''',
     "A synchronized retry spike followed the partner restart. Use a reproducible offset for incident replay."),
    ("support/bulk-replay",4,"Preview a support replay without writing to the queue",
     "relay/recovery/preview.py",'''def preview(db, status, limit=25):
    return db.execute(
        "SELECT event_id FROM quarantine WHERE status = ? ORDER BY failed_at LIMIT ?",
        (status, limit),
    ).fetchall()''',"Support needs a count and a sample before requeueing a large batch."),
    ("ops/quiet-hours",5,"Separate overnight warnings from pages",
     "ops/escalation.toml",'timezone = "Asia/Tokyo"\nquiet_start = "22:00"\nquiet_end = "07:00"\npage_on = ["oldest_age", "receipt_gap"]',
     "The overnight rota has a single primary. Latency and receipt gaps still page immediately."),
    ("partner/returns-eu",6,"Trial a separate queue for European returns",
     "relay/partners/returns-eu.json",dump({"id":"returns-eu","topics":["return.received"],"enabled":False,"timeout_ms":1800}),
     "Regional inspection records require a dedicated recipient. Leave the subscription disabled pending sign-off."),
    ("perf/receipt-retention",7,"Prune expired receipts in small transactions",
     "ops/queries/prune.sql","DELETE FROM receipts WHERE event_id IN (\n  SELECT event_id FROM receipts WHERE received < :cutoff ORDER BY received LIMIT 250\n);",
     "A single cleanup transaction delayed checkout writes. Limit the lock to 250 deletions per pass."),
]
for branch,parent,title,path,data,why in branches:
    git("switch","-qc","relay/"+branch,stack[parent][1])
    git("branch","--set-upstream-to",stack[parent][1])
    sides.append((branch.split("/")[-1],"relay/"+branch,why))
    change(title,{path:data},why)
    change("Record the pilot exit criteria for "+branch.split("/")[-1].replace("-"," "),
           {"docs/experiments/"+branch.split("/")[-1]+".md":f"# {title}\n\n{why}\n\nRun the offline suite and repeat the Singapore replay before promotion."})
git("switch","-q",tip)
# Keep the machine-generated history isolated. Three regional agents check
# in a half-hourly sample for seven days, including a midweek carrier outage.
soak = "relay/perf/soak"
git("switch","-qc",soak,stack[5][1])
git("branch","--set-upstream-to",stack[5][1])
sides.append(("soak",soak,"Inspect the 7-day load test. Look for the carrier outage on Wednesday and compare recovery in the three regions."))
change("Record half-hourly traffic replays in local CSV snapshots",{
    "bench/README.md":"""# Carrier soak

Three regional agents publish observations every 30 minutes.
The timestamp is UTC. Lag is the age of the oldest unacknowledged event.
All traffic is synthetic. Each regional log covers one day.
"""}, "Separate samples preserve the exact point at which latency changed. Keep this generated history off the release branch.")
start = (today-timedelta(days=today.weekday()+7)).replace(hour=0,minute=0,second=0)
regions = ["Tokyo", "Sydney", "Singapore"]
for slot in range(7*48):
    for agent,city in enumerate(regions):
        stamp = start + timedelta(minutes=slot*30+agent)
        path = f"bench/{city.lower()}/{stamp:%Y-%m-%d}.csv"
        header = "time_utc,requests,p95_ms,lag_seconds,retries,parked\n"
        previous = header if slot%48==0 else text(path)
        peak = 7 <= (stamp.hour + [9,11,8][agent])%24 <= 20
        backlog = max(0,12-abs(slot-121)) if city=="Singapore" else 0
        latency = 28 + 7*peak + (slot*31+agent*13)%9 + backlog
        lag = 12 + (slot*17+agent*5)%21 + backlog*18
        retries = 2 + (slot*11+agent)%13 + backlog*28
        requests = 3500 + 4300*peak + (slot*739+agent*163)%2200
        data = f"{stamp:%H:%M},{requests},{latency},{lag},{retries},{backlog//3}"
        put(path, previous+data)
        git("add",path)
        label = "Delivery lag above budget" if lag>120 else "Checkout replay"
        git("commit","-qm",f"{city} · {label} at {stamp:%a %H:%M} UTC ({latency} ms p95)",at=stamp,agent=city)
        if slot == 114 and agent == 1:
            last_normal = git("rev-parse", "HEAD")
        if slot%48==0:
            git("tag",f"relay-soak-{city.lower()}-{stamp:%a}".lower())
        if slot%48==0 or backlog in (7,12):
            git("notes","--ref=deck","add","-m",f"{requests:,} requests, {retries} retries. Oldest event **{lag} s**. " +
                ("The carrier is returning 429s. Pause cohort expansion." if lag>120 else "The queue is within the 120 second budget."))
git("switch","-q",tip)
for i,(_,branch,_) in enumerate(stack):
    git("branch","--set-upstream-to",stack[i-1][1] if i else "main",branch)
for name,branch,_ in stack[:-1]+sides:
    git("worktree","add","-q",str(root/name),branch)

# Use real Deck anchors and storage. Keep review dates in reading order.
catalog = [(name,branch,goal) for name,branch,goal in stack+sides]
clock = today - timedelta(days=2)
def thread(path, lines, *messages, author="user", resolved=None, reopen=False):
    global clock
    st = store.Store(str(wt))
    def apply(data, who):
        global clock
        clock += timedelta(minutes=7)
        return st.apply(data,who,at=clock.strftime("%Y-%m-%dT%H:%M:%SZ"))["id"]
    if lines == "folder":
        a = anchor.capture_path(str(wt), path, "folder")
    elif lines == "commit":
        a = anchor.capture_commit(str(wt), path)
    else:
        a = anchor.capture(str(wt),path,[lines,lines] if isinstance(lines,int) else lines)
    tid = apply({"op":"create","anchor":a,"body":messages[0]},author)
    for msg in messages[1:]:
        author = "agent" if author=="user" else "user"
        apply({"op":"comment","thread":tid,"body":msg},author)
    if resolved:
        apply({"op":"resolve","thread":tid,"kind":resolved},author)
    if reopen:
        apply({"op":"reopen","thread":tid,"body":"The latest replay reproduced this. Please check the regional sample too."},"user")


# Each branch has its own active discussion, independent of shared Viewed marks.
for name,branch,goal in catalog:
    wt = root/name
    if branch==tip:
        continue
    compare = git("for-each-ref","--format=%(upstream:short)",f"refs/heads/{branch}") or "main"
    save_context(str(wt),json.dumps({
        "title": name.replace("-", " ").title(),
        "summary": goal,
        "keep": [f"Compare with {compare} to see only this layer.",
                 "The pilot is limited to Tokyo, Sydney and Singapore."]}))
    if name=="storage":
        thread("relay/sql/002_outbox.sql",3,"Do order IDs stay unique across tenants?", "Currently yes. The importer assigns them globally, and the FK relies on that.",resolved="answered")
        thread("relay/sql/007_due.sql",1,"Can you include the query plan for a million queued rows?")
    elif name=="contracts":
        thread("relay/contracts.py",(8,14),"Do we want to allow a single segment without a dot?","Every shipped topic uses two segments. Is that a protocol requirement or just a convention?")
        thread("relay/contracts/order.created.json",5,"Would an old mobile client emit this without a customer ID?")
    elif name=="checkout":
        thread("relay/checkout.py",(5,8),"Please add a rollback test where serialization fails after the order insert.")
        thread("relay/checkout.py",8,"Why derive the key from the order?", "This event fires once per order. Subsequent updates use independently assigned event IDs.",resolved="answered")
    elif name=="delivery":
        thread("relay/dispatch.py",9,"How do we handle a connection reset before there is an HTTP status?")
        thread("relay/batch.py",1,"Let's set the default to 50 for the pilot.","The latest replay stayed under budget at 100. Should this follow the regional policy?")
    elif name=="recovery":
        thread("relay/recovery/replay.py",(4,9),"Should a missing event return a 404 or a successful no-op?", author="agent")
        thread("relay/recovery/policy.py",2,"Document whether this includes the initial delivery.")
        thread("relay/recovery/park.py",(3,7),"Does the payload keep the original event ID?", "Yes. It stays in a separate key column on the parked row.",resolved="answered")
    elif name=="telemetry":
        thread("relay/metrics.py",9,"How much time does this spend holding a read lock on the live queue?")
        thread("ops/metrics/receipt_gap.sql",1,"What happens before we have the first receipt?",author="agent")
    elif name=="routing":
        thread("relay/routes.py",7,"Cache these manifests once per process. We should avoid filesystem reads on every event.")
        thread("relay/partners/returns.json",4,"Confirm the warehouse team expects delivery confirmations as well as returns.")
    elif name=="canary":
        thread("relay/canary.py",(4,6),"How do we stop an invalid percentage from enrolling everyone?")
        thread("deploy/regions/ap-southeast-1.toml",3,"Keep this at one percent until the carrier recovers.", "Agreed. The current config matches the pilot limit.",resolved="manual")
    elif name=="soak":
        for day in range(7):
            for city in regions:
                path=f"bench/{city.lower()}/{start+timedelta(days=day):%Y-%m-%d}.csv"
                if day==2 and city=="Singapore":
                    thread(path,(24,30),"The Wednesday spike exceeds our 120 second lag budget. Can we split retry volume by carrier?",
                           "The trace attributes most retries to the primary carrier. Should we route the next replay through the fallback?")
                elif day==2:
                    thread(path,26,f"Was the {city} control group on the same worker build?", "Yes, only the carrier differs.",resolved="answered")
                elif day==6:
                    thread(path,49,f"Can we compare this final {city} sample with the same local time on Monday?")
    else:
        samples = {
          "fulfillment":("relay/contracts/shipment.delivered.json","Will the old carrier still send a proof reference for contactless delivery?"),
          "lease-watch":("ops/metrics/abandoned.sql","Count expired owners separately from expired events."),
          "runbooks":("docs/on-call/rollback.md","Please include the dashboard link for the release owner."),
          "jitter":("relay/jitter.py","How wide should this window be for the first attempt?"),
          "bulk-replay":("relay/recovery/preview.py","Guard the limit and make timestamp ties deterministic."),
          "quiet-hours":("ops/escalation.toml","Which rota covers regional holidays?"),
          "returns-eu":("relay/partners/returns-eu.json","Keep this disabled until the new endpoint is in the allowlist."),
          "clock-skew":("relay/clock.py","Could hiding negative values mask a bad host clock?"),
          "receipt-retention":("ops/queries/prune.sql","Can we use the ledger watermark as a second safety check?"),
        }
        filename,question=samples[name]
        thread(filename,1,question,author="agent" if name in ("quiet-hours","clock-skew") else "user")
    if name in ("bulk-replay","jitter","receipt-retention","quiet-hours","checkout","telemetry"):
        put("docs/next-replay.md",f"# {name}\n\n{goal}\n\nRepeat the run with ten concurrent tenants and one slow recipient.")
    if name=="jitter":
        put("relay/jitter.py",text("relay/jitter.py").replace("    return crc32", '    if ceiling < 0:\n        raise ValueError("negative jitter window")\n    return crc32'))
    if name=="quiet-hours":
        put("ops/escalation.toml",text("ops/escalation.toml")+'weekends = "primary"\n')
        git("add","ops/escalation.toml")

wt=root/"rollout"
save_context(str(wt),json.dumps({
    "title": "Regional delivery pilot",
    "summary": "Checkout no longer waits for reporting. Each order is saved with a message to send later, so reports may be late but nothing is lost.",
    "attention": [
        {"title": "Singapore is still too slow", "text": "It took 137 seconds against a limit of 120. Keep it at 1% of traffic."},
        {"title": "Replays must reuse the same ID", "text": "A new one would count the order twice.", "code": "relay/recovery/replay.py"}],
    "added": [
        {"title": "Saving with the order", "text": "Took checkout from 86 ms back to 32.", "code": "relay/checkout.py"},
        {"title": "Setting bad messages aside", "text": "They used to take up 62% of the sending time.", "code": "relay/recovery/park.py"}],
    "next": ["Decide whether a failed login should pause a partner.", "Check that eight attempts last through the night."],
    "keep": ["Checkout under 50 ms for 95% of orders. Delivery within 120 seconds."]}))
put("project/materials/replay.csv",text("ops/replay.csv"))
put("project/materials/handoff.md","Synthetic pilot. Re-run the carrier timeout case before expanding Singapore.")
seed_documents(wt, focus_sha)
put("project/materials/structure.md", """
    # How the rollout fits together

    - `deploy/` — Each region sets its own cohort and batch size. Singapore is still at 1%.
    - `docs/` — Pilot criteria and the on-call steps for failed deliveries.
    - `ops/` — Replay samples, alerts and the queries behind the dashboard.
    - `relay/` — Checkout saves a durable event. A separate worker sends it to reporting.
    - `relay/recovery/` — Quarantine permanent failures so other orders can still go through.
    - `tests/` — Exercise worker failures, replay safety and rollout thresholds.
""")
thread("relay", "folder", "Where does checkout stop and delivery begin? Which files would change if reporting moved to a different service?")
thread("HEAD~1", "commit", "Should these tests travel with the release gate change so we can verify each commit on its own?")

thread("relay/dispatch.py",(15,16),"What keeps one bad payload from blocking the queue?",
       "The dispatcher moves a permanent failure to `quarantine` and continues the batch.\n\n- **422** leaves the hot queue.\n- **429** stays eligible for retry.\n- The eighth failed delivery is parked regardless of status.",
       "Could you add a test with a 422 followed by a valid order in the same batch?")
thread("relay/recovery/policy.py",(5,9),"Should a partner-wide 401 really park every single event?","Agreed that this could create a replay storm. Should we pause delivery for that partner until the credentials are refreshed?")
thread("relay/recovery/policy.py",2,"How long does eight attempts give us in practice?",
       "The delays before the final attempt sum to **635 seconds**, excluding network time.\n\n```text\n5 + 10 + 20 + 40 + 80 + 160 + 320 = 635\n```",
       "That is too short for overnight maintenance. Can we make this a time budget instead?",
       "A deadline measured from creation would count time waiting in the backlog. Should it begin at the first failed send?", "First failed send. Please cover a queue that was already an hour behind.")
thread("relay/recovery/park.py",(3,8),"Can a crash leave the event in neither table?",
       "Both writes share the transaction in `relay/dispatch.py`. A failure before commit rolls them back together.",resolved="answered")
thread("relay/recovery/replay.py",(5,7),"Why preserve created instead of resetting it when a ticket is retried?",
       "Support measures end-to-end delay from checkout. We set **due** to the current time and keep **created** for that measurement.",resolved="answered")
thread("relay/recovery/replay.py",(9,12),"How should we report a replay that was already picked up by another operator?",author="agent")
thread("relay/recovery/replay.py",3,"Two support agents might click Replay at once. Can you demonstrate this with separate database connections?")
thread("relay/recovery/inspect.py",(2,4),"Can support filter by status before paging through the oldest failures?")
thread("relay/sql/009_quarantine.sql",(4,6),"Does the payload include information we should redact before retaining it for seven days?",author="agent")
thread("relay/sql/010_failed_at.sql",1,"Can you confirm this matches the sort order?",
       "The query orders by `failed_at, event_id`, matching the index exactly.",resolved="answered")
thread("tests/recovery/test_replay.py",(8,12),"Assert that the second dispatch uses the same idempotency key.")
thread("tests/recovery/test_http_409.py",7,"One carrier uses 409 for duplicates. Could this be a successful delivery?", "That varies by partner. Do we have an example with a matching receipt?")
thread("tests/recovery/test_http_429.py",7,"Keep this regression test even after the next policy change.","Will do. It protects the quota exception.",resolved="manual")
thread("docs/recovery.md",(3,5),"Please include a worked example for a failed delivery. Start with the read-only inspection command.")
thread("docs/deploy.md",7,"Where does the upgrade run if the pilot database is read-only?",author="agent")
thread("ops/queries/parked.sql",1,"Should the status counts be grouped by topic as well?",author="agent")
thread("ops/alerts/quarantine.json",(3,4),"Can we avoid paging for a single spike?","The threshold spans 15 minutes. I can add a second consecutive window if needed.","Let's compare that against Friday's traffic.")
thread("relay/checkout.py",(5,8),"What happens to a duplicate checkout?","The unique order ID aborts the insert and leaves the original event alone.",resolved="answered")
thread("relay/dispatch.py",11,"An exception here would stop the loop before we record the attempt. Please cover a timeout without a response.")
thread("relay/retry.py",(6,9),"Two workers can race on the composite key. Do we retry if the timestamp collides?",author="agent")
thread("relay/receipts.py",(2,6),"Keeping the first acknowledgement looks good.",resolved="manual")
thread("relay/sql/003_receipts.sql",3,"Do timestamps use UTC seconds?","Yes. Replay fixtures and the worker use Unix timestamps in seconds.",resolved="answered")
thread("relay/routes.py",(6,9),"Does this parse every partner file on every dispatch?","Yes. The current version only serves offline replay. A persistent worker will need a cache.", "Please scope that cache to one config generation.")
thread("relay/partners/returns.json",3,"Does the EU pilot need a separate subscription?", "It lives on `relay/partner/returns-eu` and remains disabled.",resolved="answered")
thread("relay/metrics.py",(8,10),"Can a failed dashboard query prevent us from seeing other gauges?","Right now it can. Should we isolate each query and surface a separate scrape error?", "Yes. Keep a partial snapshot and include the bad query's name.")
thread("ops/metrics/receipt_gap.sql",1,"An empty receipts table reports zero seconds. Is that the right signal after the first shipment?",author="agent")
thread("ops/metrics/oldest_age.sql",1,"Can old replayed records trigger a false alarm?","Yes, the query includes every record and uses the original checkout time.",resolved="answered",reopen=True)
thread("ops/panels/abandoned.json",4,"Do we have ten workers per region?", "This is a count of expired event leases, not distinct workers.",resolved="answered")
thread("relay/canary.py",(5,6),"Does the hash remain stable across Python restarts?", "Yes, SHA-256 on UTF-8 bytes gives the same cohort across processes.",resolved="answered")
thread("deploy/regions/ap-southeast-1.toml",(3,5),"Should we cut the batch size before changing enrollment?",author="agent")
thread("deploy/regions/ap-northeast-1.toml",3,"Can this go above 5% while the release gate is red?", "The rollout suite limits every region to 5%.",resolved="answered")
thread("relay/gate.py",(4,5),"Please ensure an age exactly at the threshold does not block promotion.")
thread("docs/pilot.md",(3,4),"Please record the next replay window and who owns the Singapore handoff.")
thread("ops/replay.csv",4,"Do we have another sample for Singapore after the carrier recovered?")
thread("docs/on-call/privacy.md",5,"Include a redacted example so support can copy the format.")
thread("relay/report.py",(6,9),"What does this return for an empty CSV?", "No rows, so the caller sees no failures. I'd prefer an explicit missing-data warning. Should that block promotion?")

# Mark real patches. Leave the central recovery commit partly read, several
# later islands of read work, and one local file changed since it was read.
shas=git("rev-list","--reverse","--topo-order","main..HEAD").splitlines()
units=gitx.commit_units(str(wt),shas)
pivot=shas.index(focus_sha)
keys=[]
for i,sha in enumerate(shas):
    cu=units[sha]
    for u in cu["files"] or []:
        if i<pivot or (i==pivot and (u["path"].startswith("tests/recovery/test_http_") or u["path"].startswith(("docs/", "ops/")) or u["path"] in ("README.md","relay/sql/010_failed_at.sql"))) or (i>pivot and i%9 in (2,3,4)):
            keys.append(dict(u,unit=sha,aid=cu["aid"]))


def mark(items,branch=tip):
    viewed.append(str(wt),"mark",items,lambda u: {
        "branch":branch,"wt":wt.name,"view":"worktree" if u["unit"]=="worktree" else "commits",
        "unit":u["unit"],"core":u.get("core"),"aid":u.get("aid")})

mark(keys)
# Put the first unread replay on Wednesday's Singapore incident. These are
# patches on the soak branch alone and do not change the rollout's progress.
wt = root/"soak"
normal = git("rev-list", "relay/06-telemetry.." + last_normal).splitlines()
mark([dict(u,unit=sha,aid=cu["aid"]) for sha,cu in gitx.commit_units(str(wt),normal).items()
      for u in cu["files"] or []],soak)
wt = root/"rollout"
put("docs/pilot.md",text("docs/pilot.md").replace("153 seconds","141 seconds"))
mark([dict(u,unit="worktree") for u in gitx.patch_ids(str(wt),gitx.head(str(wt)),gitx.snapshot(str(wt)))])
put("docs/pilot.md",text("docs/pilot.md").replace("141 seconds","137 seconds").replace("until the carrier recovers","through the next replay"))
put("ops/replay.csv",text("ops/replay.csv").replace("12000,48,153,4","18000,46,137,2"))
git("add","ops/replay.csv")
put("deploy/regions/ap-southeast-1.toml",text("deploy/regions/ap-southeast-1.toml").replace("batch_size = 100","batch_size = 50"))
put("relay/gate.py",text("relay/gate.py").replace("oldest_age > 120","oldest_age >= 120"))
put("tests/test_gate.py",text("tests/test_gate.py").replace("50, 120, 12","50, 119, 12"))
put("docs/on-call/privacy.md",text("docs/on-call/privacy.md")+"\nExample evidence\n\n```text\n1732203000  ev_73  422\n```")
put("ops/replay-next.toml",'region = "ap-southeast-1"\nrequests = 24000\nbatch_size = 50\nconcurrency = 10')
put("tests/recovery/test_mixed_batch.py",'''
    from relay.checkout import create_order
    from relay.dispatch import drain
    from tests.base import OrderCase


    class MixedBatch(OrderCase):
        def test_one_bad_record(self):
            create_order(self.db, "b13", "cu_009", self.now)
            drain(self.db, lambda key, body: 422 if key == self.key else 204, self.now)
            self.assertEqual(self.count("quarantine"), 1)
            self.assertEqual(self.count("receipts"), 1)
''')
thread("tests/recovery/test_mixed_batch.py",(8,11),"Can we also test a bad record at the end of the batch?",author="agent")
thread("ops/replay-next.toml",2,"Will doubling the sample size breach the carrier sandbox quota?")
thread("relay/gate.py",4,"This now rejects equality while the rollout contract allows it. Which behavior do we want?", author="agent")
thread("docs/on-call/privacy.md",(11,12),"Could the example show the topic as well as the event ID?")
for name,branch,goal in catalog:
    check=store.Store(str(root/name))
    if check.check():
        raise ValueError(check.check())
print(f"{len(catalog)+1} worktrees including the original, {len(shas)} commits in the rollout, first unread {focus_sha[:7]}")
print(f"Run deck open {wt}")
