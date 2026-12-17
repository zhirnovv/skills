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
                      "code": "\n".join(lines),
                      "in": count, "churn": int(git("rev-list", "--count", sha, "--", path)),
                      "symbols": [{"name": symbol, "ref": f"{path}:{line}", "in": count}]})
    parts[0].update(href="dispatch.html", linkText="Read the dispatcher line by line")
    parts[3].update(href="retry-budget.md", linkText="Why a 429 can go to quarantine")
    parts[0]["why"] = "Sending before the write transaction keeps slow network calls from blocking checkout."
    change = git("log", "-1", "--format=%h", "--fixed-strings",
                 "--grep=Dispatch each event outside the write transaction", sha)
    parts[0]["ref"] = f"Git note · {change}"
    links = [(c["id"], "dispatch", c["n"]) for c in callers]
    links += [("dispatch", part["id"], 1) for part in parts[1:]]
    links += [(p, "sqlite", 1) for p in ("batch", "receipts", "recovery/park", "retry")]
    links.append(("dispatch", "send", 1))
    save("delivery-map.html", {
        "title": "Delivery architecture",
        "module": "relay/dispatch", "repo": "Relay", "method": "Refs count incoming calls shown here · commits through this snapshot",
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
    seed_architecture(wt, sha)
    save("checkout-budget.md", """# Why reporting moved out of checkout

Checkout had a **50 ms** budget. Waiting for reporting pushed replay latency to **86 ms p95**.

Support could live with a delay if an order event survived a crash. Checkout now writes the order and its event together. The worker can send it later.

Follow the handoff in the [delivery map](delivery-map.html) or step through [the dispatcher](dispatch.html).

See the Git note on *Stop calling reporting from inside checkout* and `relay/checkout.py:4–8`.
""")
    save("retry-budget.md", """# Why a 429 can still end up in quarantine

A rate limit usually clears, so Relay retries a 429. But the eighth failed attempt exhausts the budget before the worker checks the HTTP status.

The event keeps its ID in quarantine. Support can [replay it](replay-flow.html) once the partner recovers.

Compare [three failure cases](failure-paths.html) at `relay/recovery/policy.py:5–10`.
""")
    save(".order", """architecture.html
checkout-budget.md
delivery-map.html
dispatch.html
failure-paths.html
retry-budget.md
retry-options.md
replay-flow.html
replay-rationale.md
delivery-contract.md
pilot-gates.md
""")


def seed_architecture(wt, sha):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=wt, text=True).strip()

    sha = git("rev-parse", sha)

    def note(subject):
        commit = git("log", "-1", "--format=%h", "--fixed-strings", "--grep=" + subject, sha)
        return f"Git note · {commit} · {subject}"

    def source(path, first, last):
        lines = git("show", f"{sha}:relay/{path}.py").splitlines()
        return {"ref": f"relay/{path}.py:{first}–{last}", "code": "\n".join(lines[first-1:last])}

    checkout = note("Stop calling reporting from inside checkout")
    dispatch = note("Dispatch each event outside the write transaction")
    receipt = note("Keep the first receipt when an acknowledgement is repeated")
    park = note("Quarantine permanent failures without blocking the rest of the batch")
    reporting = {"id": "report", "label": "Reporting", "type": "External system", "external": True,
                 "description": "Consumes order events.",
                 "why": "A worker can crash just after sending. Reporting needs to recognize the same event on the next attempt.",
                 "ref": receipt}
    code = {
        "level": "Code", "title": "Which failures leave the queue?",
        "summary": "A 422 goes straight to quarantine. A 429 gets another chance until the eighth failure.",
        "columns": [
            [{"id": "drain", "label": "drain()", "type": "Function", **source("dispatch", 8, 19)}],
            [{"id": "policy", "label": "permanent()", "type": "Function",
              "why": "Dropping every 4xx would lose valid orders during rate limiting. The policy gives 408, 425 and 429 time to recover.",
              **source("recovery/policy", 1, 10)}],
            [{"id": "park", "label": "quarantine()", "type": "Function", **source("recovery/park", 1, 8)},
             {"id": "retry", "label": "retry()", "type": "Function", **source("retry", 1, 10)}]
        ],
        "links": [
            {"from": "drain", "to": "policy", "label": "Check failure",
             "href": "retry-budget.md", "linkText": "Why retries stop", **source("dispatch", 13, 18)},
            {"from": "policy", "to": "park", "label": "True",
             "why": "The dispatcher parks this event and can continue with the next order.", "ref": park},
            {"from": "policy", "to": "retry", "label": "False",
             "why": "Backoff gives the partner a chance to recover before the next attempt.", **source("retry", 1, 10)}
        ]
    }
    components = {
        "level": "Components", "title": "Inside the delivery worker",
        "summary": "The dispatcher handles each response separately. One failed delivery can leave the queue while the batch continues.",
        "columns": [
            [{"id": "read", "label": "Batch reader", "type": "Component", **source("batch", 1, 8)}],
            [{"id": "send", "label": "Dispatcher", "type": "Component", "inside": code,
              "href": "delivery-map.html", "linkText": "Explore the delivery files",
              "why": "The pilot spent 62% of worker time retrying invalid payloads. The dispatcher now separates temporary failures from those that need intervention.",
              "ref": park}],
            [{"id": "receipt", "label": "Receipt writer", "type": "Component", **source("receipts", 1, 6)},
             {"id": "retry", "label": "Retry scheduler", "type": "Component", **source("retry", 1, 10)},
             {"id": "park", "label": "Quarantine", "type": "Component", **source("recovery/park", 1, 8)}]
        ],
        "links": [
            {"from": "read", "to": "send", "label": "Due events", **source("batch", 4, 8)},
            {"from": "send", "to": "receipt", "label": "2xx", "why": "A duplicate acknowledgement must preserve the first receipt.", "ref": receipt},
            {"from": "send", "to": "retry", "label": "Temporary", **source("recovery/policy", 1, 10)},
            {"from": "send", "to": "park", "label": "Permanent",
             "why": "Keep the original event ID so support can replay the event safely.", "ref": park}
        ]
    }
    containers = {
        "level": "Containers", "title": "Where checkout hands off delivery",
        "summary": "Checkout saves the order and its event together. A separate worker sends the event to reporting.",
        "columns": [
            [{"id": "api", "label": "Checkout", "type": "Python", **source("checkout", 4, 8)}],
            [{"id": "db", "label": "Order store", "type": "SQLite",
              "why": "A single transaction prevents a crash from leaving an order without a delivery record.", **source("checkout", 4, 8)}],
            [{"id": "worker", "label": "Delivery worker", "type": "Python", "inside": components,
              "why": "The worker sends the event before opening the write transaction. A slow partner cannot hold the checkout writer lock.",
              "ref": dispatch}],
            [reporting]
        ],
        "links": [
            {"from": "api", "to": "db", "label": "Writes both", **source("checkout", 4, 8)},
            {"from": "worker", "to": "db", "label": "Polls outbox", **source("batch", 1, 8)},
            {"from": "worker", "to": "report", "label": "Sends event", **source("dispatch", 8, 14)}
        ]
    }
    context = {
        "level": "Context", "title": "How Relay keeps checkout fast",
        "summary": "Customers can finish an order while reporting catches up in the background.",
        "columns": [
            [{"id": "user", "label": "Customer", "type": "Person", "external": True,
              "description": "Places an order.", **source("checkout", 4, 8)}],
            [{"id": "relay", "label": "Relay", "type": "Software system", "inside": containers,
              "href": "checkout-budget.md", "linkText": "Why reporting moved out of checkout",
              "description": "Saves and delivers events.",
              "why": "Waiting for reporting pushed checkout to 86 ms p95 in replay, above the 50 ms budget. Support accepted a delay as long as the event survives a crash.",
              "ref": checkout}],
            [reporting]
        ],
        "links": [
            {"from": "user", "to": "relay", "label": "Checks out", **source("checkout", 4, 8)},
            {"from": "relay", "to": "report", "label": "Delivers later",
             "why": "Reporting can lag behind checkout. The local outbox keeps the event available until the worker can deliver it.", "ref": checkout}
        ]
    }
    sketch = {
        "title": "Replaying a parked event",
        "summary": "Support returns one event to the delivery queue without changing its identity.",
        "columns": [
            [{"id": "park", "label": "Quarantine", "type": "Table", **source("recovery/park", 1, 8)}],
            [{"id": "replay", "label": "replay()", "type": "Function",
              "href": "replay-rationale.md", "linkText": "Why quarantine keeps the event ID",
              "why": "An order can produce several events. Keeping the original event ID lets the recipient recognize a repeated delivery of this particular event.",
              **source("recovery/replay", 1, 12)}],
            [{"id": "queue", "label": "Outbox", "type": "Table", **source("batch", 1, 8)}]
        ],
        "links": [
            {"from": "park", "to": "replay", "label": "Find by ID",
             "why": "Once a replay succeeds the parked row is gone. A second replay finds nothing.", **source("recovery/replay", 3, 12)},
            {"from": "replay", "to": "queue", "label": "Requeue",
             "why": "Reusing the event ID makes a duplicate recognizable even after a worker crash.", "ref": receipt}
        ]
    }
    for name, data in [("replay-flow", sketch), ("architecture", context)]:
        with (wt / "project/materials" / (name + ".html")).open("x") as f:
            f.write(render("diagram", data, sha))
