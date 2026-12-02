"""Headless Claude runner for vr's Ask Claude button (DESIGN.md §3.6).

One worker thread runs one `claude -p` job at a time; the rest wait in a
FIFO queue. A job's prompt is the text of `vr show T --now` plus the mode's
instructions. The NDJSON stream is relayed to the JobHub as job events and
saved raw to <review>/runs/R-NNNN.jsonl (last 20 kept). On success the reply
is appended to the thread as `claude`; a failure appends nothing.

Public: enqueue(hub, wt, thread_id, mode, force=False) -> job,
why_not_ask(wt, th, mode, ...) -> str, running_job(wt, thread_id) -> job | None,
stop(job_id) -> job | False, list_jobs() -> [job], get_job(id), wait(id),
shutdown() (stop every job; called when the server exits).
"""

import atexit
import collections
import json
import os
import queue
import re
import signal
import subprocess
import threading
import time
import uuid
from pathlib import Path

from . import gitx, pin, store

RULES_FILE = str(Path(__file__).resolve().parent / "claude-rules.md")
KEEP_RUNS = 20
KEEP_JOBS = 50
MAX_TURNS = 15
STOP_GRACE = 5.0           # SIGINT, then SIGKILL after this many seconds
WALL_TIMEOUT = 20 * 60     # a job running longer than this is stopped
TEXT_CAP = 20000           # job["text"] keeps the last this many characters
DELTA_FLUSH = 0.15         # coalesce text deltas into one event per this many seconds

SCHEMA = {
    "type": "object",
    "required": ["reply", "action"],
    "properties": {
        "reply": {"type": "string"},
        "action": {"enum": ["answer", "edit", "wontfix", "need-input"]},
        "resolve": {"type": "boolean"},
        "files_changed": {"type": "array", "items": {"type": "string"}},
    },
}
# Triage decides where a thread belongs, not what to answer.
TRIAGE_SCHEMA = {
    "type": "object",
    "required": ["reply", "action"],
    "properties": {
        "reply": {"type": "string"},
        "action": {"enum": ["repin", "discard", "keep"]},
        "path": {"type": "string"},
        "lines": {"type": "array", "items": {"type": "integer"}},
    },
}


def schema_for(mode):
    return TRIAGE_SCHEMA if mode == "triage" else SCHEMA

# Read-only shell commands a run may use, each matched from its first word
# (Claude Code checks every part of a compound command on its own, so one
# unlisted part denies the whole command: claude-rules.md asks for one
# command per call). The natural ones for finding your way in a worktree.
READ_CMDS = ["Bash(git diff *)", "Bash(git log *)", "Bash(git show *)", "Bash(git status *)",
             "Bash(git status)", "Bash(git ls-files *)", "Bash(git ls-tree *)", "Bash(git grep *)",
             "Bash(git blame *)", "Bash(ls)", "Bash(ls *)", "Bash(file *)", "Bash(head *)", "Bash(wc *)"]
READ_TOOLS = ["Read", "Grep", "Glob"] + READ_CMDS
# git diff/log/show --output=FILE writes a file: deny it in every mode (deny
# rules win over the allow rules above).
DENY_TOOLS = ["Bash(git diff *--output*)", "Bash(git log *--output*)", "Bash(git show *--output*)"]
MODES = ("answer", "fix", "verify", "triage")
TOOLS = {
    "answer": READ_TOOLS + ["Bash(vr show *)"],
    "verify": READ_TOOLS + ["Bash(vr show *)"],
    "triage": READ_TOOLS + ["Bash(vr show *)"],
    "fix": READ_TOOLS + ["Edit", "Write", "Bash(gofmt *)"],
}

# Why a run ended without a reply, by the result event's subtype: what the
# card shows (a failed run posts nothing).
FAIL_TEXT = {
    "error_max_turns": f"Stopped at the {MAX_TURNS}-turn cap; nothing was posted. "
                       "Ask again or narrow the question.",
    "error_max_budget_usd": "Stopped at the spending cap; nothing was posted.",
    "error_during_execution": "Claude Code failed during the run; nothing was posted.",
    "error_max_structured_output_retries": "Claude did not return a valid structured reply; "
                                           "nothing was posted. Ask again.",
}
# `nice` runs claude (build_command), so a claude that can't be started
# shows up as nice's exit status (126 not executable, 127 not found), not
# as an OSError from Popen.
NOT_STARTED = {
    126: "Claude Code could not be started: {cmd} is not executable; nothing was posted.",
    127: "Claude Code could not be started: {cmd} was not found (check VR_CLAUDE or PATH); "
         "nothing was posted.",
}

# What a run in each mode is doing, for refusals while it is on (doing()).
DOING = {"answer": ("answering", "about to answer"), "fix": ("fixing", "about to fix"),
         "verify": ("verifying", "about to verify"), "triage": ("triaging", "about to triage")}


def doing(job):
    """'fixing T-…' wording for job: 'fixing', or 'about to fix' while
    queued; None once it has ended."""
    if job.get("state") not in ("queued", "running"):
        return None
    now, later = DOING.get(job.get("mode"), DOING["answer"])
    return now if job.get("state") == "running" else later


MODE_TEXT = {
    "answer": (
        "Mode: Answer.\n"
        "Reply to the latest comment in thread {tid} above. Do not edit any file. "
        "Read the code you need, then return the structured reply "
        "(action `answer`, `wontfix` or `need-input`; files_changed empty)."
    ),
    "fix": (
        "Mode: Fix.\n"
        "Make the smallest change in this worktree that does what thread {tid} asks. "
        "You may run gofmt on Go files you touched. Do not build, test, stage or commit; "
        "say in the reply that the change is unverified. Return the structured reply "
        "(action `edit` with files_changed, or `wontfix` / `need-input` without editing)."
    ),
    "verify": (
        "Mode: Verify.\n"
        "The code at thread {tid}'s anchor changed after the thread was opened (see the "
        "`## now` block above). Decide whether the current code addresses what the first "
        "comment of the thread asked for. If it says the file was deleted, say so in the "
        "reply: a deleted file addresses the comment only when removing it is what was asked. "
        "Do not edit any file. Return the structured reply: "
        "action `answer` with resolve true if it is addressed (say briefly why), or action "
        "`need-input` with resolve false saying what is still missing; files_changed empty."
    ),
}

MODE_TEXT["triage"] = (
    "Mode: Triage.\n"
    "Thread {tid} no longer sits cleanly on the code: the `## now` block above says whether it "
    "is an orphan (its commit left the branch in a rebase or amend, the code is still found) or "
    "lost (commit gone, code not found). Find the code the thread is about in the current worktree. Do not edit any file. Return the structured reply with one "
    "action:\n"
    "- `repin` when the comment still applies to code that exists now: `path` and `lines` "
    "[start, end] (1-based, in the current worktree file) of that code. In reply, say what it "
    "is pinned to now, and restate the question if the code changed what it should ask.\n"
    "- `discard` when the comment no longer applies (the code is gone, or the concern is moot "
    "now). Say why in one or two sentences.\n"
    "- `keep` when you can't tell; say what the reviewer should look at.\n"
    "Do not resolve: whether the code addresses the comment is the reviewer's call. "
    "files_changed empty."
)

UNVERIFIED = "Unverified: headless Fix ran no builds or tests; check it before committing."


# --- state ------------------------------------------------------------------------

class _NullHub:
    def publish(self, ev):
        pass

    def set_since(self, wt, tree):
        pass


_lock = threading.Lock()
_queue = queue.Queue()
_jobs = collections.OrderedDict()      # id -> job (internal dict, includes _private keys)
_worker = None
_claude_marks = {}                      # (realpath wt, path) -> blob id of the content Claude left


def _norm(wt):
    return os.path.realpath(wt)


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _public(job):
    out = {k: v for k, v in job.items() if not k.startswith("_")}
    out["doing"] = doing(job)
    return out


def _publish(job, include_job=True, **extra):
    ev = {"type": "job", "wt": job["wt"], "job_id": job["id"],
          "thread_id": job["thread_id"], "state": job["state"]}
    ev.update(extra)
    if include_job:
        ev["job"] = _public(job)
    try:
        job["_hub"].publish(ev)
    except Exception:
        pass  # a broken subscriber must not kill the job


def _set_state(job, state, **fields):
    with _lock:
        job["state"] = state
        job.update(fields)
        if state != "running":
            job["stopping"] = False
    _publish(job)


# --- public API -------------------------------------------------------------------

def list_jobs():
    """Known jobs, oldest first (public fields only)."""
    with _lock:
        return [_public(j) for j in _jobs.values()]


def jobs():
    return list_jobs()


def get_job(job_id):
    with _lock:
        j = _jobs.get(job_id)
        return _public(j) if j else None


def wait(job_id, timeout=None):
    """Block until the job leaves queued/running; return its public dict (None if unknown)."""
    with _lock:
        j = _jobs.get(job_id)
    if not j:
        return None
    j["_done"].wait(timeout)
    return get_job(job_id)


def why_not_ask(wt, th, mode, held=None, p=None, live=None):
    """Why a job in mode doesn't apply to th ('' when it does), so no key or
    stale page queues a run that would resolve or discard a thread it
    doesn't fit. held (pin.why_held) and p (th's pin state, read against
    live, pin.live_targets) are computed when not given."""
    tid = th.get("id", "thread")
    if th.get("broken"):
        return f"{tid} is broken: {th.get('error')}"
    if th.get("status") != "open":
        return f"{tid} is resolved; reopen it first"
    if mode == "fix":
        # Facts only: whether Answer applies instead is the page's to say
        # (it isn't on the user's turn).
        if th.get("intent") == "question":
            return f"{tid} is a question; Fix is for change requests"
        if th.get("side") == "old":
            return f"{tid} is on deleted lines (the old side); Fix edits the new code"
        if th.get("path") and not os.path.lexists(os.path.join(wt, th["path"])):
            return f"{tid}: {th['path']} no longer exists; Fix edits existing files"
    if mode in pin.NEEDS:
        held = pin.why_held(wt) if held is None else held
        if held:  # both judge the pin state, which is provisional then
            return f"{tid} not sent to {mode}: {held}"
        return pin.why_not(mode, th, p or pin.pin_of(wt, th, live))
    return ""


def running_job(wt, thread_id, queued=False):
    """The job running on thread_id in wt (public dict), or None. A queued
    job hasn't read the thread yet, so it counts only with queued=True: a
    reply may go in before it starts, but resolving, clearing or sending a
    thread with a run on its way would leave the run answering a closed one."""
    states = ("queued", "running") if queued else ("running",)
    with _lock:
        for j in _jobs.values():
            if (j["thread_id"] == thread_id and j["state"] in states
                    and _norm(j["wt"]) == _norm(wt)):
                return _public(j)
    return None


class DirtyGuard(store.StateError):
    """Fix refused because the file holds edits Claude didn't make
    (dirty_reason); the one refusal force=True overrides."""

    def __init__(self, msg):
        super().__init__(msg, {"force": True})


def enqueue(hub, wt, thread_id, mode, force=False):
    """Queue a headless Claude job on one thread; returns the job dict.

    ValueError: bad mode or unknown thread. store.StateError: why_not_ask
    refuses it, a job for this thread is already queued or running, or
    (DirtyGuard) the dirty-file guard refused Fix (pass force=True to override).
    """
    if mode not in MODES:
        raise ValueError("mode must be answer, fix, verify or triage")
    wt = gitx.toplevel(wt)
    st = store.Store(wt)
    th = st.get(thread_id)
    if th is None:
        raise ValueError(f"no thread {thread_id}")
    why = why_not_ask(wt, th, mode)
    if why:
        raise store.StateError(why)
    if mode == "fix" and not force:
        why = dirty_reason(wt, th)
        if why:
            raise DirtyGuard(why)
    with _lock:
        for j in _jobs.values():
            if (j["thread_id"] == thread_id and _norm(j["wt"]) == _norm(wt)
                    and j["state"] in ("queued", "running")):
                raise store.StateError(f"a job for {thread_id} is already {j['state']} ({j['id']})",
                                       {"job": j["id"]})
        job = {"id": uuid.uuid4().hex[:8], "wt": wt, "thread_id": thread_id, "mode": mode,
               "force": bool(force), "state": "queued", "created": _now(), "started": None,
               "ended": None, "run": None, "cost": None, "turns": None, "denials": [],
               "tools": [], "text": "", "error": None, "comment": None, "resolved": False,
               "action": None, "session_id": None, "edited": [], "stopping": False,
               "_hub": hub or _NullHub(), "_proc": None, "_stop": False,
               "_done": threading.Event()}
        _jobs[job["id"]] = job
        while len(_jobs) > KEEP_JOBS:
            old_id = next(iter(_jobs))
            if _jobs[old_id]["state"] in ("queued", "running"):
                break
            _jobs.popitem(last=False)
        _ensure_worker()
    _publish(job)
    snap = _public(job)  # as queued: once put, the worker may move it on
    _queue.put(job["id"])
    return snap


def stop(job_id):
    """Stop a job: drop it if queued; SIGINT then SIGKILL after 5 s if running.

    Returns the job dict, or False if no such queued/running job.
    """
    with _lock:
        job = _jobs.get(job_id)
        if not job or job["state"] not in ("queued", "running"):
            return False
        job["_stop"] = True
        proc = job["_proc"]
        queued = job["state"] == "queued"
        job["stopping"] = not queued
    if queued:
        _set_state(job, "stopped", ended=_now())
        job["_done"].set()
        return _public(job)
    # Running: it ends once the process exits (up to STOP_GRACE later);
    # until then the UI says it is stopping.
    _publish(job)
    if proc is not None:
        _signal(proc, signal.SIGINT)

        def _kill():
            if proc.poll() is None:
                _signal(proc, signal.SIGKILL)
        t = threading.Timer(STOP_GRACE, _kill)
        t.daemon = True
        t.start()
    return dict(_public(job), stopping=True)


def shutdown(grace=STOP_GRACE):
    """Stop every queued/running job (the server is exiting): SIGINT each
    claude process group, SIGKILL whatever is left after `grace` seconds.
    Without this, a Fix job outlives the server and keeps editing the worktree."""
    with _lock:
        live = [j for j in _jobs.values() if j["state"] in ("queued", "running")]
        for j in live:
            j["_stop"] = True
            if not j.get("error"):
                j["error"] = "stopped: vr server shut down"
    procs = []
    for j in live:
        if j["state"] == "queued":
            _set_state(j, "stopped", ended=_now())
            j["_done"].set()
        elif j["_proc"] is not None:
            procs.append(j["_proc"])
            _signal(j["_proc"], signal.SIGINT)
    deadline = time.monotonic() + grace
    for p in procs:
        try:
            p.wait(max(0.0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            pass
    for p in procs:
        if p.poll() is None:
            _signal(p, signal.SIGKILL)
    # Give the worker a moment to record marks for partial Fix edits.
    for j in live:
        j["_done"].wait(max(0.5, deadline - time.monotonic()))
    return len(live)


atexit.register(shutdown)


def dirty_reason(wt, th):
    """Why Fix must be refused on th (str), or None.

    The anchored file is dirty when it differs from HEAD, unless its current
    content is exactly what a previous Fix job left (Claude's own edit). A
    Fix that ran on top of the user's edits (forced) leaves no mark, so
    their edits stay protected (_mark_changes).
    """
    path = th.get("path")
    if not path:
        return None
    try:
        differs = gitx.file_differs(wt, "HEAD", path) if gitx.head(wt) else True
    except gitx.GitError:
        differs = True
    if not differs:
        return None
    mark = _claude_marks.get((_norm(wt), path))
    if mark is not None and mark == _blob_id(wt, path):
        return None
    return (f"{path} has uncommitted changes Claude didn't make; "
            "commit or stash them, or run Fix anyway (force)")


def build_prompt(wt, th, mode, live=None):
    """The text of `vr show T --now` plus the mode's instructions."""
    from . import cli
    text = cli.thread_text(th)
    try:
        text += "\n\n" + cli.format_now(cli.now_view(wt, th, live))
    except Exception as e:  # the thread still goes out; Claude can read the file
        text += f"\n\n## now · unavailable ({e})"
    # The prompt is an argv value: it must not start with "-" (the thread file
    # starts with "---", which the CLI would parse as an option).
    head = f"Review thread {th['id']} from vr (`vr show {th['id']} --now`):"
    return head + "\n\n" + text + "\n\n" + MODE_TEXT[mode].format(tid=th["id"])


# Session-identity variables a parent Claude Code session leaks into the
# server's environment (when vr was started from Claude's Bash). If the child
# inherits them it reports the parent's session id, and --resume could attach
# to the parent's session.
_PARENT_SESSION_VARS = ("CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION",
                        "CLAUDE_PID", "CLAUDE_CODE_MESSAGING_SOCKET",
                        "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_CHILD_NOTES_DIR",
                        "CLAUDE_CODE_SESSION_ATTENDED", "CLAUDE_CODE_ENTRYPOINT")


def child_env(base=None):
    """Environment for the `claude -p` child: the server's, minus parent-session identity."""
    env = {k: v for k, v in (os.environ if base is None else base).items()
           if k not in _PARENT_SESSION_VARS}
    env["VR_JOB"] = "1"
    return env


def claude_bin():
    """The claude executable the runner starts: $VR_CLAUDE or `claude`."""
    return os.environ.get("VR_CLAUDE", "claude")


def build_command(wt, prompt, mode, session=None):
    reviews = os.path.join(wt, "project", "reviews")
    cmd = ["nice", "-n", "10", claude_bin(), "-p", prompt,
           "--output-format", "stream-json", "--verbose", "--include-partial-messages",
           "--append-system-prompt-file", RULES_FILE,
           "--json-schema", json.dumps(schema_for(mode), separators=(",", ":")),
           "--max-turns", str(MAX_TURNS),
           "--permission-mode", "dontAsk",
           "--allowedTools", ",".join(TOOLS[mode])]
    deny = list(DENY_TOOLS)
    if mode == "fix":
        deny += [f"Edit(/{reviews}/**)", f"Write(/{reviews}/**)"]
    cmd += ["--disallowedTools", ",".join(deny)]
    if session:
        cmd += ["--resume", session]
    return cmd


# --- worker -----------------------------------------------------------------------

def _ensure_worker():
    global _worker
    if _worker is None or not _worker.is_alive():
        _worker = threading.Thread(target=_work, name="vr-runner", daemon=True)
        _worker.start()


def _work():
    while True:
        job_id = _queue.get()
        with _lock:
            job = _jobs.get(job_id)
        if not job or job["state"] != "queued":
            continue
        try:
            _run(job)
        except Exception as e:  # never let one job kill the worker
            _set_state(job, "failed", ended=_now(), error=f"{type(e).__name__}: {e}")
        finally:
            job["_done"].set()


def _signal(proc, sig):
    try:
        os.killpg(proc.pid, sig)
    except (ProcessLookupError, PermissionError):
        try:
            proc.send_signal(sig)
        except ProcessLookupError:
            pass


def _blob_id(wt, path):
    """Git blob id of the worktree file (None when it is missing): the same
    id a snapshot() tree records for it, so marks compare with trees."""
    if not os.path.isfile(os.path.join(wt, path)):
        return None
    try:
        return gitx.run(wt, ["hash-object", "--", path]).strip() or None
    except gitx.GitError:
        return None


def _new_run(runs_dir):
    """Create runs/R-NNNN.jsonl exclusively; prune to the last KEEP_RUNS. Returns (id, path)."""
    os.makedirs(runs_dir, exist_ok=True)
    nums = [int(m.group(1)) for n in os.listdir(runs_dir)
            if (m := re.match(r"^R-(\d+)\.jsonl$", n))]
    n = max(nums, default=0) + 1
    while True:
        rid = f"R-{n:04d}"
        path = os.path.join(runs_dir, rid + ".jsonl")
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
            os.close(fd)
            break
        except FileExistsError:
            n += 1
    for old in sorted(nums + [n])[:-KEEP_RUNS]:
        try:
            os.unlink(os.path.join(runs_dir, f"R-{old:04d}.jsonl"))
        except OSError:
            pass
    return rid, path


def _tool_summary(name, inp):
    inp = inp if isinstance(inp, dict) else {}
    for k in ("command", "file_path", "pattern", "path", "url", "description"):
        v = inp.get(k)
        if isinstance(v, str) and v:
            s = v if k != "file_path" else os.path.basename(v) or v
            if k == "pattern" and inp.get("path"):
                s += f" in {inp['path']}"
            s = " ".join(s.split())
            return s[:117] + "..." if len(s) > 120 else s
    return ""


def _run(job):
    wt, tid, mode = job["wt"], job["thread_id"], job["mode"]
    st = store.Store(wt)
    th = st.get(tid)
    if th is None:
        _set_state(job, "failed", ended=_now(), error=f"thread {tid} is missing")
        return
    # The thread may have changed while the job waited (resolved from the
    # terminal, its file deleted): the rules enqueue checked still decide.
    # One snapshot of the live code serves the check, the prompt and a
    # Fix's "since" tree.
    live = pin.live_targets(wt)
    why = why_not_ask(wt, th, mode, live=live)
    if why:
        _set_state(job, "failed", ended=_now(), error=f"Not run: {why}.")
        return
    pre_tree = None
    if mode == "fix":
        pre_tree = live["new"]
        # The job names its snapshot: the hub keeps one per worktree (the
        # latest Fix's), and the page offers "Show since Claude" only on
        # the card whose job took it.
        with _lock:
            job["since"] = pre_tree
        try:
            job["_hub"].set_since(wt, pre_tree)
        except Exception:
            pass
    prompt = build_prompt(wt, th, mode, live)
    # The last comment Claude sees: a user comment after it makes the
    # reply late (_write_back).
    job["_seen"] = len(th.get("comments") or [])
    # Resume only a session an earlier job recorded. `claude_session` may be the
    # id of the interactive terminal session that ran /v:review; resuming that
    # would fail (other project dir) or write into the user's live session.
    session = th.get("claude_job_session")
    cmd = build_command(wt, prompt, mode, session)
    rid, run_path = _new_run(st.runs_dir)
    env = child_env()

    with _lock:
        job.update(state="running", started=_now(), run=rid)
    _publish(job)
    if job["_stop"]:
        _set_state(job, "stopped", ended=_now())
        return

    err_tail = collections.deque(maxlen=40)
    proc = subprocess.Popen(cmd, cwd=wt, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            start_new_session=True, text=True, encoding="utf-8",
                            errors="replace", bufsize=1)
    with _lock:
        job["_proc"] = proc
        stop_now = job["_stop"]
    if stop_now:
        _signal(proc, signal.SIGINT)

    def _read_err():
        for line in proc.stderr:
            err_tail.append(line.rstrip("\n"))
    t_err = threading.Thread(target=_read_err, daemon=True)
    t_err.start()

    def _timeout():
        if proc.poll() is None:
            with _lock:
                job["error"] = f"timed out after {WALL_TIMEOUT // 60} min"
            stop(job["id"])
    wall = threading.Timer(WALL_TIMEOUT, _timeout)
    wall.daemon = True
    wall.start()

    result = None
    buf, last_flush = [], time.monotonic()
    # Under --json-schema the reply arrives as the StructuredOutput tool's
    # input, streamed as input_json_delta: relay its `reply` string as it grows.
    so_index, so_reply = None, ReplyScanner()

    def flush():
        nonlocal buf, last_flush
        delta = "".join(buf)
        buf = []
        if delta:  # a block's opening delta can be empty: send no empty events
            with _lock:
                job["text"] = (job["text"] + delta)[-TEXT_CAP:]
            _publish(job, include_job=False, text_delta=delta)
        last_flush = time.monotonic()

    with open(run_path, "w", encoding="utf-8") as raw:
        for line in proc.stdout:
            raw.write(line)
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if not isinstance(ev, dict):
                continue
            typ = ev.get("type")
            if typ == "stream_event":
                e = ev.get("event") or {}
                d = e.get("delta") or {}
                et = e.get("type")
                if et == "message_start":
                    so_index = None
                elif et == "content_block_start":
                    cb = e.get("content_block") or {}
                    if cb.get("type") == "tool_use" and cb.get("name") == "StructuredOutput":
                        so_index, so_reply = e.get("index"), ReplyScanner()
                        if job["text"] or buf:
                            buf.append("\n\n")  # set the reply apart from text before it
                elif et == "content_block_delta":
                    if d.get("type") == "text_delta":
                        buf.append(d.get("text") or "")
                    elif d.get("type") == "input_json_delta" and e.get("index") == so_index:
                        buf.append(so_reply.feed(d.get("partial_json") or ""))
                    if time.monotonic() - last_flush >= DELTA_FLUSH:
                        flush()
            elif typ == "assistant":
                for c in (ev.get("message") or {}).get("content") or []:
                    if isinstance(c, dict) and c.get("type") == "tool_use":
                        if c.get("name") == "StructuredOutput":
                            continue
                        flush()
                        tool = {"name": c.get("name"), "summary": _tool_summary(c.get("name"), c.get("input")),
                                "id": c.get("id"), "denied": False}
                        with _lock:
                            job["tools"] = (job["tools"] + [tool])[-30:]
                        _publish(job, include_job=False, tool=tool)
            elif typ == "user":
                # A denied call comes back as an error tool_result: mark its chip.
                denied = [c.get("tool_use_id") for c in (ev.get("message") or {}).get("content") or []
                          if isinstance(c, dict) and c.get("type") == "tool_result"
                          and c.get("is_error") and _is_denial(c.get("content"))]
                if _mark_denied(job, denied):
                    flush()
                    _publish(job)
            elif typ == "system" and ev.get("session_id"):
                with _lock:
                    job["session_id"] = ev["session_id"]
            elif typ == "result":
                result = ev
        flush()
    rc = proc.wait()
    wall.cancel()
    t_err.join(timeout=2)
    for pipe in (proc.stdout, proc.stderr):
        try:
            pipe.close()
        except OSError:
            pass
    with _lock:
        job["_proc"] = None

    if result:
        denials = []
        for d in result.get("permission_denials") or []:
            if isinstance(d, dict):
                name = d.get("tool_name") or d.get("name") or "?"
                s = _tool_summary(name, d.get("tool_input") or d.get("input"))
                denials.append(f"{name}: {s}" if s else name)
        with _lock:
            job.update(cost=result.get("total_cost_usd"), turns=result.get("num_turns"),
                       denials=denials, session_id=result.get("session_id") or job["session_id"])
        _mark_denied(job, [d.get("tool_use_id") for d in result.get("permission_denials") or []
                           if isinstance(d, dict)])

    tail = "\n".join(err_tail)
    if job["_stop"]:
        # A stop is not a failure: the error says only why the runner
        # stopped it (timeout, shutdown), never the child's reaction to
        # SIGINT; a user's stop has none.
        edited = _mark_changes(job, pre_tree)
        _set_state(job, "stopped", ended=_now(), edited=edited,
                   error=_with_edited(job["error"], edited))
        return
    sub = (result or {}).get("subtype")
    if rc != 0 or not result or result.get("is_error") or (sub and sub != "success"):
        # A sentence first (FAIL_TEXT), then what Claude Code said.
        why = []
        if sub and sub != "success":
            why.append(FAIL_TEXT.get(sub) or f"Claude Code ended the run with '{sub}'; nothing was posted.")
        if result and result.get("is_error") and isinstance(result.get("result"), str):
            why.append(result["result"][:500])
        if not result and rc in NOT_STARTED:
            why.append(NOT_STARTED[rc].format(cmd=claude_bin()))
        elif not result:
            why.append("The run ended without a result; nothing was posted.")
        if rc != 0 and not (sub and sub != "success"):
            why.append(f"The claude process exited with status {rc}.")
        if tail:
            why.append(tail[-2000:])
        if session and "conversation found" in "\n".join(why).lower():
            # The stored session can't be resumed: forget it so the next run starts fresh.
            try:
                st.apply({"op": "set", "thread": tid, "fields": {"claude_job_session": None}}, "claude")
            except store.StoreError:
                pass
        edited = _mark_changes(job, pre_tree)
        _set_state(job, "failed", ended=_now(), edited=edited,
                   error=_with_edited("\n".join(why), edited))
        return

    _write_back(job, st, result, pre_tree)


def _mark_changes(job, pre_tree):
    """Record the paths a Fix job changed since pre_tree as Claude's own edits
    (so the dirty guard doesn't blame the user). A path that already held
    the user's uncommitted edits before the run (a forced Fix) is not
    Claude's alone: it gets no mark, so the guard keeps protecting them.
    Returns the changed paths."""
    if job["mode"] != "fix" or not pre_tree:
        return []
    wt = job["wt"]
    try:
        post = gitx.snapshot(wt)
        paths = [ch["path"] for ch in gitx.name_status(wt, pre_tree, post)]
    except gitx.GitError:
        return []
    head = gitx.head(wt)
    for p in paths:
        key = (_norm(wt), p)
        before = gitx.blob_id(wt, pre_tree, p)
        if before == gitx.blob_id(wt, head, p) or (before and before == _claude_marks.get(key)):
            _claude_marks[key] = _blob_id(wt, p)
        else:
            _claude_marks.pop(key, None)
    return paths


def _with_edited(error, edited):
    if not edited:
        return error
    note = "Claude edited before it ended (partial, unverified): " + ", ".join(edited)
    return f"{note}\n{error}" if error else note


def _write_back(job, st, result, pre_tree):
    tid, mode, rid = job["thread_id"], job["mode"], job["run"]
    out = result.get("structured_output")
    if isinstance(out, str):
        try:
            out = json.loads(out)
        except ValueError:
            out = None
    ask_ev = "ask-fix" if mode == "fix" else "ask-answer"  # verify is a read-only answer
    raw = result.get("result")
    raw = raw.strip() if isinstance(raw, str) else ""
    if isinstance(out, dict) and isinstance(out.get("reply"), str) and out["reply"].strip():
        reply = out["reply"].strip()
        allowed = schema_for(mode)["properties"]["action"]["enum"]
        action = out.get("action") if out.get("action") in allowed else ("keep" if mode == "triage" else "need-input")
        resolve = mode != "triage" and bool(out.get("resolve")) and action != "need-input"
        if mode == "fix" and action == "edit" and "unverified" not in reply.lower():
            reply += "\n\n" + UNVERIFIED
    else:
        if isinstance(out, dict) and isinstance(out.get("reply"), str):
            reply = "(Claude returned an empty reply.)"
        elif raw:
            reply = "No structured reply; raw output:\n\n" + raw
        else:
            reply = "(Claude returned no reply.)"
        action, resolve = "need-input", False

    session = job.get("session_id")
    # Late: the user commented after the run read the thread (the server
    # refuses replies while a run is on, but the CLI can write any time).
    # The reply still posts, tagged late so the newer comment keeps the
    # turn on Claude (store.derive), and it changes nothing else: no
    # resolve, repin or discard on a thread Claude saw only part of.
    cur = st.get(tid) or {}
    late = _newer_user_comments(cur, job.get("_seen"))
    # Resolved from the terminal during the run (the page and the server
    # refuse that): the reply is kept, but the thread stays as it is.
    closed = cur.get("status") != "open"
    if late:
        reply += (f"\n\n(Written before your newer comment {', '.join(late)}, which this run "
                  "did not see; ask Claude again for an answer to it.)")
    elif closed:
        reply += "\n\n(Written while this thread was resolved during the run; it changed nothing.)"
    hold = bool(late) or closed  # post the reply, change nothing else
    th = st.apply({"op": "comment", "thread": tid, "body": reply,
                   "events": [ask_ev] + (["late"] if late else []), "run": rid}, "claude")
    comment_id = th["comments"][-1]["id"]
    if session and th.get("claude_job_session") != session:
        th = st.apply({"op": "set", "thread": tid, "fields": {"claude_job_session": session}}, "claude")
    if hold:
        resolve = False
    elif mode == "triage" and action == "repin":
        try:
            lines = out.get("lines") or []
            if len(lines) not in (1, 2):
                raise ValueError(f"bad lines {lines!r}")
            pin.repin(st, th, "claude", lines=lines, path=out.get("path") or None, run=rid)
        except (ValueError, gitx.GitError, store.StoreError) as e:
            st.apply({"op": "comment", "thread": tid, "body": f"Could not repin: {e}", "run": rid}, "claude")
            action = "keep"
    elif mode == "triage" and action == "discard":
        _resolve_unless_resolved(st, {"op": "resolve", "thread": tid, "kind": "discarded", "run": rid})
    elif resolve:  # never for triage
        kind = {"edit": "code-change", "answer": "answered", "wontfix": "wontfix"}[action]
        commit = "worktree" if action == "edit" else None
        if mode == "verify" and action == "answer":
            # A positive verdict on changed code: resolved by that code change.
            kind, commit = "code-change", _resolving_commit(job["wt"], th)
        _resolve_unless_resolved(st, {"op": "resolve", "thread": tid, "kind": kind,
                                      "commit": commit, "run": rid})

    edited = _mark_changes(job, pre_tree)

    _set_state(job, "done", ended=_now(), comment=comment_id, resolved=resolve, action=action,
               edited=edited, late=bool(late))
    try:
        job["_hub"].publish({"type": "changed", "what": "threads", "wt": job["wt"]})
    except Exception:
        pass


def _newer_user_comments(th, seen):
    """Ids of th's user comments (not bookkeeping) after the first `seen` comments."""
    if seen is None:
        return []
    return [c["id"] for c in (th.get("comments") or [])[seen:]
            if c.get("author") != "claude" and not store._bookkeeping(c)]


class ReplyScanner:
    """Reads the top-level "reply" string out of a JSON object that arrives
    in pieces (StructuredOutput's input_json_delta). feed(piece) returns the
    reply text decoded since the last call ('' while there is none)."""

    _ESC = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}

    def __init__(self):
        self.src = ""         # input not consumed yet
        self.i = 0            # next unread index in src
        self.depth = 0
        self.state = "scan"   # scan | key | colon | value | reply | skip-str | done
        self.key = ""
        self.after_colon = False

    def feed(self, piece):
        if self.state == "done":
            return ""
        self.src += piece
        out = []
        s = self.src
        while self.i < len(s) and self.state != "done":
            ch = s[self.i]
            if self.state in ("key", "reply", "skip-str"):
                if ch == "\\":
                    if self.i + 1 >= len(s):
                        break  # the escape is cut: wait for the rest
                    nxt = s[self.i + 1]
                    if nxt == "u":
                        if self.i + 6 > len(s):
                            break
                        code = int(s[self.i + 2:self.i + 6], 16)
                        n = 6
                        if 0xD800 <= code < 0xDC00:  # a surrogate pair: wait for both halves
                            if self.i + 12 > len(s):
                                break
                            if s[self.i + 6:self.i + 8] == "\\u":
                                low = int(s[self.i + 8:self.i + 12], 16)
                                code = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00)
                                n = 12
                        text = chr(code) if not 0xD800 <= code < 0xE000 else "\ufffd"
                    else:
                        text, n = self._ESC.get(nxt, nxt), 2
                    self._char(text, out)
                    self.i += n
                    continue
                if ch == '"':
                    self._end_string()
                else:
                    self._char(ch, out)
                self.i += 1
                continue
            if ch == '"':
                if self.depth == 1 and self.state == "scan":
                    self.state, self.key = "key", ""
                elif self.depth == 1 and self.state == "value" and self.key == "reply":
                    self.state = "reply"
                else:
                    self.state = "skip-str"
            elif ch in "{[":
                self.depth += 1
            elif ch in "}]":
                self.depth -= 1
            elif ch == ":" and self.depth == 1 and self.state == "colon":
                self.state = "value"
            elif ch == "," and self.depth == 1:
                self.state = "scan"
            self.i += 1
        self.src, self.i = s[self.i:], 0  # keep only the unread tail (a cut escape)
        return "".join(out)

    def _char(self, text, out):
        if self.state == "key":
            self.key += text
        elif self.state == "reply":
            out.append(text)

    def _end_string(self):
        if self.state == "key":
            self.state = "colon"
        elif self.state == "reply":
            self.state = "done"
        else:  # a skipped string: a value, or a string inside a nested value
            self.state = "value"


_DENIAL_RE = re.compile(r"^(Permission to use .* denied|Claude requested permissions to .* haven't granted)",
                        re.S)


def _is_denial(content):
    """True when a tool_result's content is Claude Code's permission refusal."""
    if isinstance(content, list):
        content = " ".join(c.get("text", "") for c in content if isinstance(c, dict))
    return isinstance(content, str) and bool(_DENIAL_RE.match(content.strip()))


def _mark_denied(job, ids):
    """Mark the tool chips whose call was denied; True when any changed."""
    ids = {i for i in ids if i}
    changed = False
    with _lock:
        for t in job["tools"]:
            if t.get("id") in ids and not t.get("denied"):
                t["denied"] = changed = True
    return changed


def _resolve_unless_resolved(st, op):
    """Claude's resolve; a thread someone resolved while the job ran stays
    as they left it (the store refuses a second resolve)."""
    try:
        st.apply(op, "claude")
    except store.StateError:
        pass


def _resolving_commit(wt, th):
    """Short sha of the commit that changed th's range, else "worktree"."""
    from . import anchor
    try:
        return anchor.suggest_resolving_commit(wt, th) or gitx.WORKTREE
    except (gitx.GitError, KeyError, TypeError, ValueError):
        return gitx.WORKTREE
