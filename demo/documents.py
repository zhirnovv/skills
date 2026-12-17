"""Generate local Deck examples for the synthetic Relay rollout worktree."""
import subprocess
from vr.templates import render


def seed_documents(wt, sha):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=wt, text=True).strip()

    sha = git("rev-parse", sha)
    short = sha[:7]
    folder = wt / "project/materials"

    def save(name, content, kind=None):
        with (folder / name).open("x") as f:
            f.write(render(kind, content, sha) if kind else content)

    save("retry-options.md", """# Which failures deserve a retry?

The pilot spent **62% of worker time** retrying invalid payloads. The response code helps separate a bad event from a busy partner.

| Policy | What happens after a 422 | What happens after a 429 |
| --- | --- | --- |
| Retry every failure | Occupies a worker repeatedly | Can recover after the limit resets |
| Discard every 4xx | Loses the failed event | Loses a valid order |
| **Classify and park** | Preserves the event for inspection | Tries again within the budget |

## Why this trade-off works

A parked event keeps its original ID. Support can replay it after correcting the problem, and the remaining batch can move on. The dispatcher treats 408, 425 and 429 as transient until the eighth failed delivery.

## Still open

A partner-wide 401 can fill quarantine even when every payload is valid. Consider a partner pause if authentication failures cluster across unrelated orders.

Source — the dispatch change's Git note and `relay/recovery/policy.py`.
""", "comparison")
    save("pilot-gates.md", """# Singapore is still on hold

Checkout stays under **50 ms** in each region. The oldest event in Singapore is **17 seconds** over the delivery target, so keep the cohort at 1%.

| Region | Requests | Checkout p95 | Oldest event | Parked |
| --- | --- | --- | --- | --- |
| Tokyo | 10,000 | 39 ms | 18 s | 0 |
| Sydney | 8,000 | 42 ms | 48 s | 1 |
| Singapore | 18,000 | 46 ms | **137 s** | 2 |

## Next replay

Compare the proposed batch of 50 against the current 100 using the same carrier timeout sequence. Check lag and checkout latency together before expanding enrollment.

Synthetic pilot snapshot from `ops/replay.csv`. The delivery target is 120 seconds.
""")
    save("retry-trace.md", f"""<!-- vr-commit: {sha} -->
# Following a 429 through Relay

A worker sends a new event to a partner with a full quota. The response is **429** and the event has no previous retries.

```
drain()                          dispatch.py:8
  ├─ due()                       batch.py:1
  ├─ send(event_id, payload)  →  429
  └─ permanent(429, 0)        →  false
       └─ retry()                retry.py:5
            ├─ record failure
            └─ due = now + 5s
```

## What changes on disk

The failure goes into `failures`. The row stays in `outbox` with its original event ID and an attempt count of one. No receipt is written.

## On the eighth failure

The attempt check runs before the retryable status check. Even a 429 moves into quarantine at that point. This is a source walkthrough of the recovery commit.
""")

    code = git("show", sha + ":relay/dispatch.py")
    callers = [{"label": "tests/delivery", "id": "delivery", "n": 5},
               {"label": "tests/recovery", "id": "recovery", "n": 1}]
    steps = [
        (8, 9, "Read a bounded batch", "Select due rows in a stable order. The default limit is 100."),
        (10, 11, "Deliver one event", "The event ID travels with the payload. An exception here escapes the loop."),
        (12, 14, "Acknowledge success", "Record the receipt and remove the event in the same transaction."),
        (15, 16, "Park a permanent failure", "Keep the original ID for replay, then continue with the next event."),
        (17, 18, "Schedule another attempt", "Record the failure and move the due time forward."),
        (19, 19, "Return the batch size", "This includes retries and parked events."),
    ]
    save("dispatch.html", {
        "title": "Inside the dispatcher",
        "file": "relay/dispatch.py", "start": 1, "name": "drain", "signature": code.splitlines()[7],
        "job": "Send a batch and decide the fate of each event independently.",
        "callers": callers, "out": [{"kind": "call", "label": s} for s in
                                   ("due", "send", "acknowledge", "permanent", "quarantine", "retry")],
        "code": code, "flags": [11, 15],
        "steps": [{"from": a, "to": b, "title": title, "text": text} for a, b, title, text in steps],
        "why": [{"choice": "Keep quarantined IDs", "quote": "Keep its original ID so a manual replay stays safe.",
                 "source": short + " · Git note"}],
        "open": ["Should a partner-wide 401 pause deliveries to that partner?"],
    }, "source")

    parts = []
    for ident, symbol, role, count in [
        ("dispatch", "drain", "Choose the outcome for each event", 6),
        ("batch", "due", "Read eligible events in order", 1),
        ("receipts", "acknowledge", "Record successful delivery", 1),
        ("recovery/policy", "permanent", "Check status and attempt budget", 1),
        ("recovery/park", "quarantine", "Move a failed event aside", 1),
        ("retry", "retry", "Schedule another attempt", 1),
    ]:
        path = f"relay/{ident}.py"
        lines = git("show", f"{sha}:{path}").splitlines()
        line = next(i for i, s in enumerate(lines, 1) if s.startswith(f"def {symbol}("))
        parts.append({"id": ident, "file": ident + ".py", "lines": len(lines), "role": role,
                      "in": count, "churn": int(git("rev-list", "--count", sha, "--", path)),
                      "symbols": [{"name": symbol, "ref": f"{path}:{line}", "in": count}]})
    links = [(c["id"], "dispatch", c["n"]) for c in callers]
    links += [("dispatch", part["id"], 1) for part in parts[1:]]
    links += [(p, "sqlite", 1) for p in ("batch", "receipts", "recovery/park", "retry")]
    links.append(("dispatch", "send", 1))
    save("delivery-map.html", {
        "title": "Delivery architecture",
        "module": "relay/dispatch", "repo": "Relay", "method": "Incoming calls shown · commits through this snapshot",
        "parts": parts, "callers": callers,
        "uses": [{"id": "sqlite", "kind": "db", "label": "SQLite", "detail": "Outbox, receipts, failures and quarantine."},
                 {"id": "send", "kind": "call", "label": "send", "ref": "relay/dispatch.py:11"}],
        "edges": [{"from": a, "to": b, "n": n} for a, b, n in links],
        "summary": {"does": "Send due events and acknowledge, retry or park each one.",
                    "surprise": "The eighth failure parks even a normally retryable 429.",
                    "risk": "An exception from send() can still interrupt the batch at dispatch.py:11."},
    }, "map")

    report = """# What the dispatcher guarantees

A receipt proves that the dispatcher recorded a successful response. It cannot establish that the partner saw the event only once.

| Kind | Rule | Enforcement | Failure |
| --- | --- | --- | --- |
| Guarantee | A batch requests 1–1,000 rows | `batch.py:2` | Invalid limits raise before the query |
| Guarantee | A successful delivery leaves the outbox | `dispatch.py:12–14` and `receipts.py:1–6` | A failed transaction can leave it eligible |
| Guarantee | The eighth failed attempt is parked | `recovery/policy.py:6` | A prolonged outage needs manual replay |
| Assumption | A partner deduplicates repeated event IDs | Outside this worker | A repeated delivery can repeat a side effect |

## Test the gap

Stop the worker immediately after the partner accepts an event, before the worker records its receipt. Restart it and count how many times the partner applies the same ID.

The distinction matters because `send()` runs before the database transaction starts. This is a proposed failure test based on the source.
"""
    save("delivery-contract.md", report, "contract")
    why = f"""# Why quarantine keeps the event ID

**Keep the original ID.** Replaying an order after a partial outage can repeat a delivery the partner already accepted.

## Original reason

The Git note on `{short}` records the pressure behind the change. Invalid payloads consumed **62% of worker time**. Dropping every 4xx would have discarded valid orders during rate limiting.

The team chose a separate quarantine table. Its note says “Keep its original ID so a manual replay stays safe.”

## What the code preserves

`relay/recovery/park.py` copies the ID into quarantine. Later, `relay/recovery/replay.py` copies it back to the outbox, deleting the parked record in the same transaction.

## What could still go wrong

`tests/recovery/test_replay.py` checks that a second replay finds no parked row. That test never asks the partner whether it applied an event twice. Verify the partner's deduplication behavior before changing the ID scheme.
"""
    save("replay-rationale.md", why, "rationale")

    def step(name, detail, path, first, last):
        lines = git("show", f"{sha}:relay/{path}.py").splitlines()
        return {"name": name, "detail": detail, "ref": f"relay/{path}.py:{first}–{last}",
                "code": "\n".join(lines[first - 1:last])}

    def failure(status, attempts, park, reason):
        return {
            "label": f"{status} · attempt {attempts + 1}",
            "outcome": "Park the event for manual replay." if park else "Keep the event in the outbox and retry in five seconds.",
            "steps": [
                step("Read the next event", "Fetch due rows in a stable order. The event keeps its original ID.", "batch", 4, 8),
                step("Send to the partner", f"The partner returns {status} on attempt {attempts + 1}.",
                     "dispatch", 8, 12),
                step("Classify the failure", reason, "recovery/policy", 1, 10),
                step("Move to quarantine", "Insert the parked row and delete the outbox row in one transaction. Continue the batch.",
                     "recovery/park", 1, 8) if park else
                step("Schedule the next attempt", "Record the failure and increment the attempt count. The first delay is 5 × 2⁰ seconds.",
                     "retry", 1, 10),
            ],
        }

    trace = {
        "title": "Where does a failed delivery go?",
        "intro": "Follow the same order through three failure cases. Select a case to see which branch runs.",
        "cases": [
            failure(429, 0, False, "Rate limiting is temporary. The event still has retry budget."),
            failure(422, 0, True, "The payload is invalid. An unchanged request would fail again, so this 4xx skips retries."),
            failure(429, 7, True, "The budget check runs first. Even a temporary failure goes to quarantine on the eighth attempt."),
        ],
        "evidence": "Source walkthrough of the recovery change. Expand a file reference to inspect the code.",
    }
    save("failure-paths.html", trace, "trace")
