"""vr HTTP server: JSON API, Server-Sent Events and the static UI. Stdlib only.

No auth (decision D2). The one CSRF guard: every non-GET /api request must
carry `X-VR: 1`; a cross-site page cannot send that header without a CORS
preflight, and this server never sends any CORS allow header.

Public: serve(host, port), make_server(...), JobHub. Routes: see CONTRACT.md.
"""
import hashlib
import importlib
import json
import mimetypes
import os
import queue
import re
import sys
import threading
import time
import traceback
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

from vr import anchor, gitx, pin, store

DEFAULT_PORT = 4800
LARGE_PATCH = 400 * 1024
MAX_BODY = 1024 * 1024
LOCKFILES = {
    "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "npm-shrinkwrap.json",
    "go.sum", "Cargo.lock", "poetry.lock", "uv.lock", "Pipfile.lock",
    "composer.lock", "Gemfile.lock", "bun.lockb", "flake.lock",
}
# name-status letters between two trees; "unmerged" is set from the index
# instead (_mark_unmerged): a tree has no conflict stages. Copies are not
# detected (-M only): a copied file is "added", reviewed in full.
STATUS_WORDS = {"A": "added", "M": "modified", "D": "deleted", "R": "renamed",
                "T": "type-changed"}
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".json": "application/json", ".md": "text/markdown; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
    ".map": "application/json", ".txt": "text/plain; charset=utf-8",
}
UI_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "vr-ui")


class ApiError(Exception):
    """An error reply: {"error": msg} plus any `data` fields (e.g. `job`
    for a refusal that lasts while a run is on, `force` for one the
    request can override)."""

    def __init__(self, code, msg, data=None):
        super().__init__(msg)
        self.code = code
        self.msg = msg
        self.data = data or {}


def _norm(wt):
    return os.path.realpath(wt) if wt else wt


# --- job hub ------------------------------------------------------------------

class JobHub:
    """Fan-out of events to SSE subscribers, plus job and "since Claude" state.

    publish(ev): ev is a JSON-able dict. If it carries `wt`, only streams for
    that worktree get it; otherwise every stream does. If it carries
    `job: {id, ...}`, that dict becomes the hub's latest view of the job
    (listed by jobs()).
    """

    def __init__(self, keep_jobs=50):
        self._lock = threading.Lock()
        self._subs = set()
        self._since = {}
        self._jobs = OrderedDict()
        self._keep = keep_jobs

    def publish(self, ev):
        ev = dict(ev)
        job = ev.get("job")
        with self._lock:
            if isinstance(job, dict) and job.get("id") is not None:
                self._jobs[job["id"]] = dict(job)
                self._jobs.move_to_end(job["id"])
                while len(self._jobs) > self._keep:
                    self._jobs.popitem(last=False)
            subs = list(self._subs)
        for q in subs:
            try:
                q.put_nowait(ev)
            except queue.Full:
                pass  # a stuck client loses events; it refetches on reconnect

    def subscribe(self):
        """A queue.Queue receiving every published event dict."""
        q = queue.Queue(maxsize=1000)
        with self._lock:
            self._subs.add(q)
        return q

    def unsubscribe(self, q):
        with self._lock:
            self._subs.discard(q)

    def set_since(self, wt, tree):
        """Record the pre-Fix snapshot tree for wt (drives mode=since)."""
        with self._lock:
            self._since[_norm(wt)] = tree
        self.publish({"type": "since", "wt": wt, "tree": tree})

    def get_since(self, wt):
        with self._lock:
            return self._since.get(_norm(wt))

    def jobs(self):
        """Latest known job dicts, oldest first."""
        with self._lock:
            return [dict(j) for j in self._jobs.values()]


# --- application state ----------------------------------------------------------

class App:
    def __init__(self, repo=None, ui_dir=None, poll=2.0, hub=None, home=None):
        self.repo = repo or os.environ.get("VR_REPO") or os.path.expanduser("~/zen")
        # The worktree `vr open` started the server for: the default view.
        self.home = _norm(home or os.environ.get("VR_HOME")) or None
        self.ui_dir = os.path.realpath(ui_dir or UI_DIR)
        self.poll = poll
        self.hub = hub or JobHub()
        self._wts = None
        self._wts_at = 0.0
        self._wts_lock = threading.Lock()

    # worktrees
    def worktrees(self, fresh=False):
        with self._wts_lock:
            if fresh or self._wts is None or time.monotonic() - self._wts_at > 5:
                self._wts = [w for w in gitx.list_worktrees(self.repo) if not w["bare"]]
                self._wts_at = time.monotonic()
            return list(self._wts)

    def home_wt(self, wts):
        """The listed worktree path the server was started for, if it is on disk."""
        for w in wts:
            if self.home and _norm(w["path"]) == self.home and os.path.isdir(w["path"]):
                return w["path"]
        return None

    def pick_wt(self, wt):
        """Validate wt against the repo's worktrees; default to home, else the first one."""
        wts = self.worktrees()
        if not wts:
            raise ApiError(404, "no worktrees")
        if not wt:
            return self.home_wt(wts) or wts[0]["path"]
        want = _norm(wt)
        for fresh in (False, True):
            for w in (self.worktrees(fresh=True) if fresh else wts):
                if _norm(w["path"]) == want:
                    if not os.path.isdir(w["path"]):
                        # Deleted on disk, still listed (prunable) until
                        # `git worktree prune`. Every git call would fail.
                        raise ApiError(410, f"This worktree no longer exists: {w['path']}")
                    return w["path"]
        raise ApiError(400, f"not a worktree of {self.repo}: {wt}")

    def runner(self):
        try:
            return importlib.import_module("vr.runner")
        except ModuleNotFoundError as e:
            if e.name in ("vr.runner",):
                return None
            raise


# --- diff ---------------------------------------------------------------------

def _numstat(wt, a, b, paths=None):
    args = ["diff", "--numstat", "-z", "-M", a, b]
    if paths:
        args += ["--", *paths]
    toks = gitx.run(wt, args).split("\0")
    res, i = {}, 0
    while i < len(toks) and toks[i]:
        add, dele, p = toks[i].split("\t", 2)
        if p == "":  # rename: old and new follow as their own tokens
            p = toks[i + 2]
            i += 3
        else:
            i += 1
        binary = add == "-"
        res[p] = (0 if binary else int(add), 0 if binary else int(dele), binary)
    return res


def _split_patch(text):
    """Split a multi-file patch into per-file chunks (in order), one per
    changed file. A type change (file <-> symlink) is printed as two
    sections, a deletion and an addition, under the same `diff --git`
    header line; they stay together as one chunk."""
    chunks, cur = [], []
    for line in text.splitlines(keepends=True):
        if line.startswith("diff --git ") and cur and line != cur[0]:
            chunks.append("".join(cur))
            cur = []
        cur.append(line)
    if cur:
        chunks.append("".join(cur))
    return chunks


def _is_lockfile(path):
    return os.path.basename(path) in LOCKFILES


def _empty_tree(wt):
    return gitx.run(wt, ["hash-object", "-t", "tree", "/dev/null"]).strip()


def _commit_parent(wt, sha):
    try:
        return gitx.run(wt, ["rev-parse", "--verify", "--quiet", sha + "^1"]).strip()
    except gitx.GitError:
        return _empty_tree(wt)


def _verify(wt, rev, what):
    """Full sha of any object rev names (a commit or a tree); else a 400."""
    try:
        return gitx.rev_parse(wt, rev)
    except gitx.GitError:
        raise ApiError(400, f"unknown {what} {rev!r}")


def _branch_name(wt):
    return gitx.current_branch(wt) or "this branch"


def _branch_commit(wt, rev, what, mb, head, also=None):
    """Full sha of rev, a commit of the branch (merge-base..HEAD) or `also`;
    else a 400 naming it: an unknown rev with its parameter, a known one
    (main, an amended-away commit) as not on the branch."""
    try:
        sha = gitx.commit_sha(wt, rev)
    except gitx.GitError:
        raise ApiError(400, f"unknown commit {rev!r} ({what})")
    if sha != also and not gitx.on_branch(wt, sha, mb, head or "HEAD"):
        name = "" if sha.startswith(rev.lower()) else f" ({rev})"
        raise ApiError(400, f"commit {gitx.short(sha)}{name} is not on {_branch_name(wt)}")
    return sha


def commit_range(wt, frm=None, to=None, mb=False):
    """(from, to) full shas of a commits-mode selection, oldest first.

    Both must be commits of the branch (merge-base..HEAD); to defaults to
    from (or HEAD), from to to; given newest first, the two are swapped.
    Anything else is a 400 (see _branch_commit). mb: the merge-base, when
    the caller has it."""
    mb = gitx.merge_base(wt) if mb is False else mb
    head = gitx.head(wt)
    frm_sha = _branch_commit(wt, frm, "from", mb, head) if frm else None
    if to:
        to_sha = _branch_commit(wt, to, "to", mb, head)
    elif frm_sha:
        to_sha = frm_sha
    else:
        to_sha = head
        if not to_sha or not gitx.on_branch(wt, to_sha, mb, head):
            raise ApiError(400, f"no commits on {_branch_name(wt)} since {gitx.base_ref()}")
    frm_sha = frm_sha or to_sha
    if frm_sha != to_sha and gitx.is_ancestor(wt, to_sha, frm_sha):
        frm_sha, to_sha = to_sha, frm_sha  # given newest first: diff oldest..newest
    return frm_sha, to_sha


def diff_range(app, wt, mode, frm=None, to=None, mb=False):
    """(base, target) for a compare mode. target is a tree/commit sha.
    mb: the merge-base, when the caller has it."""
    mb = gitx.merge_base(wt) if mb is False else mb
    if mode in (None, "", "worktree"):
        return mb or _empty_tree(wt), gitx.snapshot(wt)
    if mode == "head":
        h = gitx.head(wt)
        if not h:
            raise ApiError(400, "no commits")
        return mb, h
    if mode == "commits":
        frm_sha, to_sha = commit_range(wt, frm, to, mb)
        return _commit_parent(wt, frm_sha), to_sha
    if mode == "since":
        tree = app.hub.get_since(wt)
        if not tree:
            raise ApiError(404, "no Claude fix has run in this worktree since the vr server started")
        return tree, gitx.snapshot(wt)
    raise ApiError(400, f"bad mode {mode!r}")


def build_diff(wt, base, target, path=None):
    """{base, target, patch, files} for base..target (one file when path is given)."""
    ns = gitx.name_status(wt, base, target)
    if path:
        ns = [r for r in ns if r["path"] == path or r["old_path"] == path]
    stats = _numstat(wt, base, target)
    files = []
    for r in ns:
        add, dele, binary = stats.get(r["path"], (0, 0, False))
        files.append({"path": r["path"], "oldPath": r["old_path"] or r["path"],
                      "status": STATUS_WORDS.get(r["status"], r["status"]),
                      "additions": add, "deletions": dele, "binary": binary,
                      "large": bool(not path and _is_lockfile(r["path"])),
                      "hash": None})
    if path:
        if not files:
            return {"base": base, "target": target, "patch": "", "files": []}
        f = files[0]
        paths = sorted({f["path"], f["oldPath"]})
    else:
        paths = ["."] + [f":(exclude,literal){f['path']}" for f in files if f["large"]]
    patch = gitx.run(wt, ["diff", "--no-color", "--no-ext-diff", "-M", "-U3",
                          base, target, "--", *paths]) if files else ""
    chunks = _split_patch(patch)
    shown = [f for f in files if not f["large"]]
    kept = []
    if len(chunks) == len(shown):
        for f, ch in zip(shown, chunks):
            # Hashed before the size check, so a large file's viewed state
            # (keyed on the hash) still resets when it changes.
            f["hash"] = hashlib.sha1(ch.encode("utf-8", "replace")).hexdigest()
            if not path and len(ch.encode("utf-8", "replace")) > LARGE_PATCH:
                f["large"] = True
                continue
            kept.append(ch)
    else:  # unexpected pairing; keep the whole patch rather than guess
        sys.stderr.write(f"vr: {len(chunks)} patch chunks for {len(shown)} files; "
                         "per-file hashes and the size check are skipped\n")
        kept = chunks
    _hash_excluded(wt, base, target, [f for f in files if f["hash"] is None and f["large"]])
    # The new side's length, so the page knows when the last hunk reaches
    # the end of the file (no "more context" below it): only for text files
    # whose context can be expanded (modified, renamed; not large ones).
    grow = [f for f in files if f["status"] in ("modified", "renamed")
            and not f["binary"] and not f["large"]]
    try:
        counts = gitx.line_counts(wt, target, [f["path"] for f in grow]) if grow else {}
    except gitx.GitError:
        counts = {}
    for f in files:
        f["newLines"] = counts.get(f["path"])
    return {"base": base, "target": target, "patch": "".join(kept), "files": files}


def _hash_excluded(wt, base, target, files):
    """Lockfiles left out of the patch get a hash of their `git diff --raw`
    line, which holds both blob shas: cheap, and it changes with the file."""
    if not files:
        return
    paths = sorted({p for f in files for p in (f["path"], f["oldPath"])})
    try:
        raw = gitx.run(wt, ["diff", "--raw", "--no-abbrev", "-M", base, target,
                            "--", *[":(literal)" + p for p in paths]])
    except gitx.GitError:
        return
    by_path = {}
    for line in raw.splitlines():
        if line.startswith(":") and "\t" in line:
            by_path[line.split("\t")[-1]] = line
    for f in files:
        line = by_path.get(f["path"])
        if line:
            f["hash"] = hashlib.sha1(line.encode("utf-8", "replace")).hexdigest()


# --- threads --------------------------------------------------------------------

def _obj_type(wt, rev):
    try:
        return gitx.run(wt, ["cat-file", "-t", rev]).strip()
    except gitx.GitError:
        return None


# The thread actions `can` reports and the routes enforce (why_not).
ASK_MODES = ("answer", "fix", "verify", "triage")
ACTIONS = ("reply", "resolve", "discard", "send", "repin") + ASK_MODES
# Actions that wait for a run on the thread: the verb in the refusal, and
# whether a queued run counts. A reply may go in before a queued run
# starts (the run reads it then); a run reads the thread once, so a reply
# during it is one Claude never sees. Closing or handing off waits for any
# run: it would answer a closed or handed-off thread.
_WAITS = {"reply": ("reply", False), "resolve": ("resolve it", True),
          "discard": ("clear it", True), "send": ("send it", True)}


def why_not(wt, th, action, runner, held=None, p=None):
    """Why action (one of ACTIONS) doesn't apply to th now; '' when it does.
    runner is the vr.runner module or None; held (pin.why_held) and p (th's
    pin state) are computed when needed and not given."""
    return _why(wt, th, action, runner, held, p)[0]


def _why(wt, th, action, runner, held=None, p=None):
    """(reason, error data) for why_not; data carries `job` when a run is the reason."""
    tid = th.get("id", "thread")
    if action in _WAITS:
        verb, queued = _WAITS[action]
        j = runner.running_job(wt, tid, queued=queued) if runner is not None else None
        if j:
            return f"Claude is {runner.doing(j)} {tid}; {verb} when the run ends", {"job": j.get("id")}
    if action == "send":
        return store.why_not_send(th), None
    if action in ("resolve", "discard") and th.get("status") == "resolved":
        return f"{tid} is already resolved", None
    if action == "discard":
        return pin.why_not_discard(wt, th, held, p), None
    if action == "repin":
        held = pin.why_held(wt) if held is None else held
        return (f"{tid} not repinned: {held}" if held else ""), None
    if action in ASK_MODES:
        if runner is None:
            return "the Claude runner is not installed", None
        j = runner.running_job(wt, tid, queued=True)
        if j:
            return f"a job for {tid} is already {j['state']} ({j['id']})", {"job": j.get("id")}
        return runner.why_not_ask(wt, th, action, held, p), None
    return "", None  # reply with no run on it


def thread_view(wt, th, target, base, target_type=None, live=None, runner=None, held=None):
    """Thread dict plus `anchor` (where it sits in the shown diff),
    `changedSinceComment`, `pin` (pin.info against the live code) and `can`
    ({action: null | why not}, why_not for each of ACTIONS)."""
    th = dict(th)
    if th.get("broken"):
        th["can"] = {a: f"{th['id']} is broken" for a in ACTIONS}
        return th
    try:
        th["pin"] = pin.info(wt, th, live)
    except gitx.GitError as e:
        th["pin"] = {"pin": "lost", "why": str(e), "lines": None, "path": th.get("path"), "repinTo": None}
    held = pin.why_held(wt) if held is None else held
    th["can"] = {a: why_not(wt, th, a, runner, held, th["pin"]["pin"]) or None for a in ACTIONS}
    side = th.get("side", "new")
    try:
        if not th.get("lines") or not th.get("path"):
            raise ValueError("thread has no line range")
        res = anchor.resolve(wt, th, base if side == "old" else target)
    except (ValueError, KeyError, TypeError, gitx.GitError) as e:
        res = {"state": "outdated", "path": th.get("path"), "side": side,
               "lines": None, "target": target, "error": str(e)}
    # Written on uncommitted lines and not found in a commit (HEAD or
    # commits mode): the code was never in that view, so it has not
    # changed either; the panel says "uncommitted", not "outdated".
    if (res["state"] == "outdated" and th.get("dirty") and side == "new"
            and target_type == "commit"):
        res = dict(res, state="uncommitted")
    th["anchor"] = res
    # "moved" is the same text on shifted lines: not a code change, no badge.
    th["changedSinceComment"] = th.get("status") == "open" and res["state"] in ("changed", "outdated")
    th["suggestCommit"] = None
    if th["changedSinceComment"] and side == "new":
        try:
            if target_type == "commit":
                th["suggestCommit"] = anchor.suggest_resolving_commit(
                    wt, th, head=target, include_worktree=False)
            else:
                th["suggestCommit"] = anchor.suggest_resolving_commit(
                    wt, th, worktree_tree=target)
        except (gitx.GitError, KeyError, TypeError, ValueError):
            pass
    return th


def threads_payload(wt, target=None, base=None, runner=None):
    on_worktree = (target or gitx.WORKTREE) == gitx.WORKTREE
    target = gitx.resolve_rev(wt, target or gitx.WORKTREE)
    target = _verify(wt, target, "target")
    base = _verify(wt, base, "base") if base else (gitx.merge_base(wt) or target)
    ttype = _obj_type(wt, target)
    st = store.Store(wt)
    live = pin.live_targets(wt, target if on_worktree else None)  # one snapshot, not two
    held = pin.why_held(wt)
    threads = [thread_view(wt, th, target, base, ttype, live, runner, held) for th in st.list()]
    return {"wt": wt, "key": st.key, "target": target, "base": base, "threads": threads,
            "others": st.other_reviews()}


def capture_for(wt, path, lines, side, rev=None, base=None):
    """Anchor for a new thread. `rev` is the rev the new-side lines refer to,
    `base` the old side's. A commit either names must belong to the branch
    (the merge-base counts as a base, HEAD as a rev): a thread is on the
    PR's code. Trees (worktree and since snapshots) pass."""
    mb, head = gitx.merge_base(wt), gitx.head(wt)
    if base and _obj_type(wt, base) == "commit":
        _branch_commit(wt, base, "base", mb, head, also=mb)
    if side == "old":
        return anchor.capture(wt, path, lines, "old", base=base)
    if rev and rev != gitx.WORKTREE and _obj_type(wt, rev) == "commit":
        sha = _branch_commit(wt, rev, "rev", mb, head, also=head)
        if sha != head or gitx.file_differs(wt, sha, path):
            a = anchor.capture(wt, path, lines, "old", base=sha)  # reads that commit
            a.update(side="new", commit=sha, dirty=False)
            return a
    return anchor.capture(wt, path, lines, "new")


# --- watch -----------------------------------------------------------------------

class Watch:
    """stat() signatures of a worktree's git state and threads dir."""

    def __init__(self, wt):
        self.wt = wt
        self.head = gitx.git_path(wt, "HEAD")
        self.index = gitx.git_path(wt, "index")
        self.common = gitx.git_common_dir(wt)
        self.threads_dir = None
        self._key_src = None

    @staticmethod
    def _st(p):
        try:
            s = os.stat(p)
            return (s.st_mtime_ns, s.st_size, s.st_ino)
        except OSError:
            return None

    def git_sig(self):
        sig = [self._st(self.head), self._st(self.index),
               self._st(os.path.join(self.common, "packed-refs"))]
        try:
            with open(self.head) as f:
                h = f.read().strip()
        except OSError:
            h = ""
        sig.append(h)
        if h.startswith("ref: "):
            sig.append(self._st(os.path.join(self.common, h[5:])))
        return tuple(sig)

    def threads_sig(self):
        key = self.git_sig()[3]
        if self.threads_dir is None or self._key_src != key:
            try:
                self.threads_dir = store.Store(self.wt).threads_dir
            except gitx.GitError:
                self.threads_dir = ""
            self._key_src = key
        d = self.threads_dir
        try:
            names = sorted(os.listdir(d))
        except OSError:
            return (d, None)
        return (d, self._st(d), tuple((n, self._st(os.path.join(d, n))) for n in names))


# --- HTTP -------------------------------------------------------------------------

ROUTES = []


def route(method, pattern):
    rx = re.compile("^" + pattern + "$")

    def deco(fn):
        ROUTES.append((method, rx, fn))
        return fn
    return deco


class Handler(BaseHTTPRequestHandler):
    server_version = "vr"
    protocol_version = "HTTP/1.1"

    @property
    def app(self):
        return self.server.app

    def log_message(self, fmt, *args):
        if os.environ.get("VR_HTTP_LOG"):
            super().log_message(fmt, *args)

    # -- responses --
    def _send(self, code, body, ctype, extra=None):
        self.send_response(code)
        if self._unread_body():
            # The request body was never read (error before parsing, or a route
            # that takes no body). On a keep-alive connection those bytes would
            # be parsed as the next request, a smuggled one that could carry
            # X-VR (client-side desync). Close the connection instead.
            self.send_header("Connection", "close")
            self.close_connection = True
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send(code, body, "application/json; charset=utf-8", {"Cache-Control": "no-store"})

    def error(self, code, msg, data=None):
        self.json({**(data or {}), "error": msg}, code)

    # -- request parsing --
    def _unread_body(self):
        if getattr(self, "_body_read", False):
            return False
        h = self.headers
        return bool(h.get("Transfer-Encoding")) or (h.get("Content-Length") or "0").strip() != "0"

    def body_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise ApiError(400, "bad Content-Length")
        if n > MAX_BODY or n < 0:
            raise ApiError(413, f"request too large (limit {MAX_BODY // (1024 * 1024)} MB)", {"limit": MAX_BODY})
        raw = self.rfile.read(n) if n else b""
        self._body_read = True
        if not raw.strip():
            return {}
        try:
            v = json.loads(raw)
        except ValueError:
            raise ApiError(400, "body is not JSON")
        if not isinstance(v, dict):
            raise ApiError(400, "body must be a JSON object")
        return v

    def dispatch(self, method):
        self._body_read = False
        u = urlsplit(self.path)
        self.qs = {k: v[-1] for k, v in parse_qs(u.query, keep_blank_values=True).items()}
        path = u.path
        try:
            if self.headers.get("Transfer-Encoding"):
                raise ApiError(400, "Transfer-Encoding is not supported")
            if path == "/api" or path.startswith("/api/"):
                if method != "GET" and self.headers.get("X-VR") != "1":
                    raise ApiError(403, "missing X-VR header")
                for m, rx, fn in ROUTES:
                    mt = rx.match(path)
                    if mt and m == method:
                        return fn(self, *[unquote(g) for g in mt.groups()])
                if any(rx.match(path) for _, rx, _ in ROUTES):
                    raise ApiError(405, "method not allowed")
                raise ApiError(404, "no such route")
            if method not in ("GET", "HEAD"):
                raise ApiError(405, "method not allowed")
            return self.static(path)
        except ApiError as e:
            self.error(e.code, e.msg, e.data)
        except store.StateError as e:  # a refusal (why_not, pin, runner)
            self.error(409, str(e), e.data)
        except store.StoreError as e:
            self.error(400, str(e))
        except ValueError as e:
            self.error(400, str(e))
        except gitx.GitError as e:
            self.error(500, str(e))
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # keep the server up; report the bug
            traceback.print_exc()
            try:
                self.error(500, f"{type(e).__name__}: {e}")
            except OSError:
                pass

    def do_GET(self):
        self.dispatch("GET")

    def do_HEAD(self):
        self.dispatch("HEAD")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def do_PATCH(self):
        self.dispatch("PATCH")

    def do_OPTIONS(self):
        # Never grant CORS: a preflight gets a plain 403.
        self.dispatch("OPTIONS")

    # -- helpers --
    def wt(self, body=None):
        return self.app.pick_wt(self.qs.get("wt") or (body or {}).get("wt"))

    # -- static --
    def static(self, path):
        rel = unquote(path).lstrip("/") or "index.html"
        if rel.endswith("/"):
            rel += "index.html"
        root = self.app.ui_dir
        full = os.path.realpath(os.path.join(root, rel))
        if not (full == root or full.startswith(root + os.sep)) or not os.path.isfile(full):
            raise ApiError(404, "not found")
        ext = os.path.splitext(full)[1].lower()
        ctype = CONTENT_TYPES.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as f:
            body = f.read()
        self._send(200, body, ctype, {"Cache-Control": "no-cache"})


# --- routes ----------------------------------------------------------------------

@route("GET", r"/api/worktrees")
def r_worktrees(h):
    out = []
    wts = h.app.worktrees(fresh=True)
    for w in wts:
        exists = os.path.isdir(w["path"])
        key = None  # a prunable worktree whose dir is gone has none (git can't even chdir)
        if exists and w["branch"]:
            key = w["branch"].replace("/", "__")  # store.review_key, without asking git
        elif exists:
            try:
                key = store.review_key(w["path"])
            except (gitx.GitError, OSError):
                pass
        out.append({"path": w["path"], "name": os.path.basename(w["path"].rstrip("/")),
                    "branch": w["branch"], "head": w["head"], "detached": w["detached"],
                    "key": key, "exists": exists})
    h.json({"repo": h.app.repo, "home": h.app.home_wt(wts), "baseRef": gitx.base_ref(), "worktrees": out})


@route("GET", r"/api/log")
def r_log(h):
    wt = h.wt()
    mb, found = gitx.merge_base_found(wt)
    commits = gitx.log(wt, mb) if mb else []
    h.json({"wt": wt, "baseRef": gitx.base_ref(), "baseFound": found,
            "base": mb, "head": gitx.head(wt), "commits": commits})


@route("GET", r"/api/diff")
def r_diff(h):
    wt = h.wt()
    mode = h.qs.get("mode") or "worktree"
    mb, found = gitx.merge_base_found(wt)
    if mode == "commits":
        # The selection as full shas, so the page can match its log rows.
        frm, to = commit_range(wt, h.qs.get("from"), h.qs.get("to"), mb)
        base, target = _commit_parent(wt, frm), to
    else:
        base, target = diff_range(h.app, wt, mode, mb=mb)
    d = build_diff(wt, base, target, h.qs.get("path") or None)
    rs = gitx.repo_state(wt)
    if rs and mode in ("worktree", "since"):
        _mark_unmerged(d["files"], rs["unmerged"])
    d.update(wt=wt, mode=mode, baseRef=gitx.base_ref(), baseFound=found,
             since=h.app.hub.get_since(wt), repoState=rs)
    if mode == "commits":
        d.update({"from": frm, "to": to})
    h.json(d)


def _mark_unmerged(files, unmerged):
    """A conflicted file in a worktree view is "unmerged": the snapshot
    holds its text with the conflict markers, which are not the branch's
    code. (A commit view shows committed text, so it keeps its status.)"""
    paths = set(unmerged)
    for f in files:
        if f["path"] in paths:
            f["status"] = "unmerged"


@route("GET", r"/api/file")
def r_file(h):
    wt = h.wt()
    path, rev = h.qs.get("path"), h.qs.get("rev") or gitx.WORKTREE
    if not path:
        raise ApiError(400, "path is required")
    rev = gitx.resolve_rev(wt, rev)
    text = gitx.show_file(wt, rev, path)
    if text is None:
        raise ApiError(404, f"{path} not found at {rev}")
    h.json({"wt": wt, "rev": rev, "path": path, "text": text})


@route("GET", r"/api/threads")
def r_threads(h):
    wt = h.wt()
    h.json(threads_payload(wt, h.qs.get("target") or None, h.qs.get("base") or None, h.app.runner()))


def _after_write(h, wt, th, code=200):
    h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    target = h.qs.get("target")
    try:
        tgt = gitx.resolve_rev(wt, target or gitx.WORKTREE)
        mb = gitx.merge_base(wt) or tgt
        th = thread_view(wt, th, tgt, mb, _obj_type(wt, tgt), runner=h.app.runner())
    except gitx.GitError:
        pass
    h.json(th, code)


def _lines(lines):
    """[start, end] (or [n]) of ints, else a 400."""
    if (not isinstance(lines, list) or not 1 <= len(lines) <= 2
            or not all(isinstance(x, int) for x in lines)):
        raise ApiError(400, "lines must be [start, end]")
    return lines


@route("POST", r"/api/threads")
def r_create(h):
    b = h.body_json()
    wt = h.wt(b)
    path, lines = b.get("path"), b.get("lines")
    side = b.get("side") or "new"
    if not path or not isinstance(path, str):
        raise ApiError(400, "path is required")
    lines = _lines([lines, lines] if isinstance(lines, int) else lines)
    if side not in ("new", "old"):
        raise ApiError(400, "side must be new or old")
    if not (b.get("body") or "").strip():
        raise ApiError(400, "body is required")
    a = capture_for(wt, path, lines, side, b.get("rev"), b.get("base"))
    th = store.Store(wt).apply({"op": "create", "anchor": a, "body": b["body"]}, "user")
    _after_write(h, wt, th, 201)


def _thread_op(h, tid, action, build, b=None):
    """Load tid under the store lock (404 when missing), refuse with
    why_not(action) (409, StateError), then build(st, th) writes it. Check
    and write under one lock: a repeated click or a stale tab gets a 409,
    not a second write. action None: the store's own checks only."""
    b = h.body_json() if b is None else b
    wt = h.wt(b)
    st = store.Store(wt)
    with st.lock():
        th = st.get(tid)
        if th is None:
            raise ApiError(404, f"no thread {tid}")
        if action:
            why, data = _why(wt, th, action, h.app.runner())
            if why:
                raise store.StateError(why, data)
        th = build(st, th)
    _after_write(h, wt, th)


@route("POST", r"/api/threads/(T-\d+)/reply")
def r_reply(h, tid):
    b = h.body_json()
    _thread_op(h, tid, "reply", lambda st, th: st.apply(
        {"op": "comment", "thread": tid, "body": b.get("body")}, "user"), b)


def _resolve(h, tid, kind=None):
    """Resolve tid; kind discarded (clearing) is the discard action."""
    b = h.body_json()
    op = {"op": "resolve", "thread": tid, "kind": kind or b.get("kind") or "manual",
          "commit": None if kind else b.get("commit"), "body": b.get("body")}
    action = "discard" if op["kind"] == "discarded" else "resolve"
    _thread_op(h, tid, action, lambda st, th: st.apply(op, "user"), b)


@route("POST", r"/api/threads/(T-\d+)/resolve")
def r_resolve(h, tid):
    _resolve(h, tid)


@route("POST", r"/api/threads/(T-\d+)/discard")
def r_discard(h, tid):
    _resolve(h, tid, "discarded")


@route("POST", r"/api/threads/(T-\d+)/reopen")
def r_reopen(h, tid):
    b = h.body_json()
    _thread_op(h, tid, None, lambda st, th: st.apply(
        {"op": "reopen", "thread": tid, "body": b.get("body")}, "user"), b)


@route("POST", r"/api/threads/(T-\d+)/sent")
def r_sent(h, tid):
    b = h.body_json()
    _thread_op(h, tid, "send", lambda st, th: st.apply(
        {"op": "event", "event": "sent", "thread": tid, "body": b.get("body")}, "user"), b)


@route("POST", r"/api/threads/(T-\d+)/repin")
def r_repin(h, tid):
    """Body {lines?: [a, b], path?, body?}: re-capture the anchor on the live
    code; without lines, where the thread's code is now."""
    b = h.body_json()
    lines = b.get("lines")

    def build(st, th):
        return pin.repin(st, th, "user", lines=None if lines is None else _lines(lines),
                         path=b.get("path"), body=b.get("body"), held="")
    _thread_op(h, tid, "repin", build, b)


@route("POST", r"/api/threads/repin-auto")
def r_repin_auto(h):
    """Repin every open orphan whose code is (nearly) unchanged."""
    b = h.body_json()
    wt = h.wt(b)
    done = pin.auto_repin(store.Store(wt), "user")
    if done:
        h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    h.json({"repinned": done})


@route("POST", r"/api/threads/clear-lost")
def r_clear_lost(h):
    """Clear (resolve as discarded) every open lost thread why_not(discard)
    allows, under one lock; 409 while pins are held (pin.why_held)."""
    b = h.body_json()
    wt = h.wt(b)
    held = pin.why_held(wt)
    if held:
        raise store.StateError(f"Nothing cleared: {held}")
    st = store.Store(wt)
    runner = h.app.runner()
    live = pin.live_targets(wt)
    cleared = []
    with st.lock():
        for th in st.list():
            if th.get("broken") or th.get("status") != "open":
                continue
            p = pin.pin_of(wt, th, live)
            if p == "lost" and not why_not(wt, th, "discard", runner, held, p):
                st.apply({"op": "resolve", "thread": th["id"], "kind": "discarded",
                          "body": b.get("body")}, "user")
                cleared.append(th["id"])
    if cleared:
        h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    h.json({"cleared": cleared})


@route("POST", r"/api/threads/send-open")
def r_send_open(h):
    """Send every thread why_not(send) allows, under one lock, so two
    requests (a double click, two tabs) send each thread once."""
    b = h.body_json()
    wt = h.wt(b)
    st = store.Store(wt)
    runner = h.app.runner()
    sent = []
    with st.lock():
        for th in st.list():
            if not why_not(wt, th, "send", runner):
                st.apply({"op": "event", "event": "sent", "thread": th["id"]}, "user")
                sent.append(th["id"])
    if sent:
        h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    h.json({"sent": sent})


@route("POST", r"/api/threads/(T-\d+)/ask")
def r_ask(h, tid):
    b = h.body_json()
    wt = h.wt(b)
    mode = b.get("mode") or "answer"
    if mode not in ASK_MODES:
        raise ApiError(400, "mode must be answer, fix, verify or triage")
    if not store.Store(wt).path_of(tid):
        raise ApiError(404, f"no thread {tid}")
    runner = h.app.runner()
    if runner is None:
        raise ApiError(501, "the Claude runner is not installed")
    # Refusals are store.StateError (409); the dirty guard's data has force: true.
    h.json(runner.enqueue(h.app.hub, wt, tid, mode, force=bool(b.get("force"))), 202)


@route("POST", r"/api/jobs/([\w.-]+)/stop")
def r_stop(h, job_id):
    h.body_json()
    runner = h.app.runner()
    if runner is None:
        raise ApiError(501, "the Claude runner is not installed")
    res = runner.stop(job_id)
    if res is False:
        raise ApiError(404, f"no running job {job_id}")
    h.json(res if isinstance(res, dict) else {"id": job_id, "stopping": True})


def _jobs(h):
    runner = h.app.runner()
    for name in ("list_jobs", "jobs"):
        fn = getattr(runner, name, None) if runner else None
        if callable(fn):
            return list(fn())
    return h.app.hub.jobs()


@route("GET", r"/api/jobs")
def r_jobs(h):
    h.json({"jobs": _jobs(h)})


# Seconds of silence after which the event stream sends a ping event, so a
# page can tell a quiet server from a hung one (live.js HEARTBEAT_MS
# allows a little over two of these).
HEARTBEAT = 15


@route("GET", r"/api/events")
def r_events(h):
    wt = h.wt()
    want = _norm(wt)
    w = Watch(wt)
    q = h.app.hub.subscribe()
    try:
        h.send_response(200)
        h.send_header("Content-Type", "text/event-stream; charset=utf-8")
        h.send_header("Cache-Control", "no-store")
        h.send_header("X-Accel-Buffering", "no")
        h.send_header("Connection", "close")
        h.end_headers()
        h.close_connection = True

        def emit(ev):
            h.wfile.write(b"data: " + json.dumps(ev, ensure_ascii=False).encode("utf-8") + b"\n\n")
            h.wfile.flush()

        h.wfile.write(b"retry: 3000\n\n")
        emit({"type": "hello", "wt": wt, "since": h.app.hub.get_since(wt)})
        gsig, tsig = w.git_sig(), w.threads_sig()
        poll = h.app.poll
        next_poll = time.monotonic() + poll
        last_write = time.monotonic()
        while not getattr(h.server, "stopping", False):
            timeout = max(0.0, next_poll - time.monotonic())
            try:
                ev = q.get(timeout=timeout)
                ewt = ev.get("wt")
                # A job's state changes (events carrying `job`) go to every
                # page: the runner is one queue for all worktrees, so a job
                # elsewhere can hold up this one. Its text and tool deltas don't.
                if not ewt or _norm(ewt) == want or (ev.get("type") == "job" and "job" in ev):
                    emit(ev)
                    last_write = time.monotonic()
                continue
            except queue.Empty:
                pass
            next_poll = time.monotonic() + poll
            g, t = w.git_sig(), w.threads_sig()
            if g != gsig:
                gsig = g
                emit({"type": "changed", "what": "git", "wt": wt})
                last_write = time.monotonic()
            if t != tsig:
                tsig = t
                emit({"type": "changed", "what": "threads", "wt": wt})
                last_write = time.monotonic()
            if time.monotonic() - last_write > HEARTBEAT:
                # An event, not an SSE comment: the page's watchdog
                # (live.js) only sees events, and takes a long silence
                # for a hung server.
                emit({"type": "ping"})
                last_write = time.monotonic()
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass
    finally:
        h.app.hub.unsubscribe(q)


# --- server -----------------------------------------------------------------------

class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, addr, app):
        self.app = app
        self.stopping = False
        super().__init__(addr, Handler)

    def shutdown(self):
        self.stopping = True
        super().shutdown()


def make_server(host="0.0.0.0", port=DEFAULT_PORT, *, repo=None, ui_dir=None, poll=2.0, hub=None, home=None):
    """Bound (not yet serving) Server; `.app.hub` is the JobHub. Port 0 picks a free port."""
    return Server((host, port), App(repo=repo, ui_dir=ui_dir, poll=poll, hub=hub, home=home))


def serve(host="0.0.0.0", port=None, *, repo=None, ui_dir=None, poll=2.0):
    """Serve forever on host:port (default $VR_PORT or 4800)."""
    if port is None:
        port = int(os.environ.get("VR_PORT") or DEFAULT_PORT)
    srv = make_server(host, port, repo=repo, ui_dir=ui_dir, poll=poll)
    try:
        srv.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        srv.stopping = True
        srv.server_close()
        # Don't orphan a running `claude -p` (a Fix would keep editing the worktree).
        runner = sys.modules.get("vr.runner")
        if runner is not None:
            runner.shutdown()
