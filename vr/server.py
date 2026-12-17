"""vr HTTP server: JSON API, Server-Sent Events and the static UI. Stdlib only.

No auth (decision D2). The one CSRF guard: every non-GET /api request must
carry `X-VR: 1`; a cross-site page cannot send that header without a CORS
preflight, and this server never sends any CORS allow header.

Public: serve(host, port), make_server(...), Hub. Routes: see CONTRACT.md.
"""
import hashlib
import json
import mimetypes
import os
import queue
import re
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

from vr import anchor, gitx, pin, store, viewed

DEFAULT_PORT = 4800
LARGE_PATCH = 400 * 1024
MAX_BODY = 1024 * 1024
LOCKFILES = gitx.LOCKFILES  # moved to gitx; kept for old callers
MAX_VIEWED_KEYS = 5000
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
    """An error reply: {"error": msg} plus any `data` fields."""

    def __init__(self, code, msg, data=None):
        super().__init__(msg)
        self.code = code
        self.msg = msg
        self.data = data or {}


def _norm(wt):
    return os.path.realpath(wt) if wt else wt


# --- event hub ----------------------------------------------------------------

class Hub:
    """Fan-out of events to SSE subscribers.

    publish(ev): ev is a JSON-able dict. If it carries `wt`, only streams for
    that worktree get it; otherwise every stream does.
    """

    def __init__(self):
        self._lock = threading.Lock()
        self._subs = set()

    def publish(self, ev):
        ev = dict(ev)
        with self._lock:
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


# --- application state ----------------------------------------------------------

class App:
    def __init__(self, repo=None, ui_dir=None, poll=2.0, hub=None, home=None):
        repo = repo or os.environ.get("VR_REPO")
        if not repo:
            try:
                repo = gitx.main_worktree(os.getcwd())
            except gitx.GitError:
                raise ValueError("vr: no repo to serve: set VR_REPO, or start it inside a git worktree") from None
        self.repo = repo
        # The worktree `vr open` started the server for: the default view.
        self.home = _norm(home or os.environ.get("VR_HOME")) or None
        self.ui_dir = os.path.realpath(ui_dir or UI_DIR)
        self.poll = poll
        self.hub = hub or Hub()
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


# --- diff ---------------------------------------------------------------------

def _numstat(wt, a, b, paths=None):
    args = [*gitx.PID_CFG, "diff", "--numstat", "-z", "-M", "--no-relative", "--no-textconv", a, b]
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


_split_patch = gitx.split_patch  # moved to gitx; kept for old callers
_is_lockfile = gitx.is_lockfile


def _empty_tree(wt):
    return gitx.empty_tree(wt)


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
    """(from, to) of a commits-mode selection, oldest first: full shas, or
    "worktree" (the uncommitted changes, always the newer end).

    Commits must be on the branch (merge-base..HEAD); to defaults to from
    (or HEAD), from to to; given newest first, the two are swapped; two
    commits where neither contains the other are refused. Anything else is
    a 400 (see _branch_commit). mb: the merge-base, when the caller has it."""
    W = gitx.WORKTREE
    mb = gitx.merge_base(wt) if mb is False else mb
    head = gitx.head(wt)
    frm_sha = W if frm == W else (_branch_commit(wt, frm, "from", mb, head) if frm else None)
    if to == W:
        to_sha = W
    elif to:
        to_sha = _branch_commit(wt, to, "to", mb, head)
    elif frm_sha:
        to_sha = frm_sha
    else:
        to_sha = head
        if not to_sha or not gitx.on_branch(wt, to_sha, mb, head):
            raise ApiError(400, f"no commits on {_branch_name(wt)} since {gitx.base_ref(wt)}")
    frm_sha = frm_sha or to_sha
    if frm_sha == W and to_sha != W:
        frm_sha, to_sha = to_sha, frm_sha  # the worktree is always the newer end
    elif frm_sha != to_sha and to_sha != W:
        if gitx.is_ancestor(wt, to_sha, frm_sha):
            frm_sha, to_sha = to_sha, frm_sha  # given newest first: diff oldest..newest
        elif not gitx.is_ancestor(wt, frm_sha, to_sha):
            raise ApiError(400, f"commits {gitx.short(frm_sha)} and {gitx.short(to_sha)} are not "
                                "on one line of history (neither contains the other)")
    return frm_sha, to_sha


def commits_view(wt, frm=None, to=None, mb=False):
    """(from, to, base, target) of a commits-mode selection: commit_range's
    ends; base is from's first parent (the empty tree for a root), HEAD
    (the empty tree with no commits) when from is the worktree; target is
    to, or the snapshot tree when to is the worktree."""
    W = gitx.WORKTREE
    frm, to = commit_range(wt, frm, to, mb)
    if frm == W:
        base = gitx.head(wt) or gitx.empty_tree(wt)
    else:
        base = _commit_parent(wt, frm)
    target = gitx.snapshot(wt) if to == W else to
    return frm, to, base, target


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
        return commits_view(wt, frm, to, mb)[2:]
    raise ApiError(400, f"bad mode {mode!r}")


def _lock_excludes(entries):
    """Pathspecs leaving lockfiles out of a shown patch: an entry whose new
    path is one (and its old path, unless another entry has it). A file
    renamed away from a lockfile name stays in, as a rename."""
    news = {e["path"] for e in entries}
    out = []
    for e in entries:
        if gitx.is_lockfile(e["path"]):
            out.append(":(top,exclude,literal)" + e["path"])
            if e["oldPath"] != e["path"] and e["oldPath"] not in news:
                out.append(":(top,exclude,literal)" + e["oldPath"])
    return out


def _has_hunk(chunk):
    return chunk.startswith("@@ ") or "\n@@ " in chunk


def _diff_attrs(wt, entries):
    """True when an attribute changes how git diffs one of entries' paths
    here (diff unset by -diff or binary, or a driver): the shown patch is
    then not the pinned id patch (gitx.pid_env)."""
    paths = sorted({p for e in entries for p in (e["path"], e["oldPath"])})
    try:
        out = gitx.run(wt, ["check-attr", "-z", "--stdin", "diff"],
                       input="".join(p + "\0" for p in paths).encode("utf-8", "surrogateescape"))
    except gitx.GitError:
        return True
    toks = out.split("\0")
    return any(toks[i + 2] != "unspecified" for i in range(0, len(toks) - 2, 3))


def build_diff(wt, base, target, path=None):
    """{base, target, patch, files} for base..target (one file when path is
    given). The patch uses gitx's pinned diff settings, so each file's
    chunk also gives its id: f["pid"] (and an internal f["core"], dropped
    by viewed.review_files). With path, no ids are computed."""
    entries = gitx.diff_raw(wt, base, target)
    if path:
        entries = [e for e in entries if e["path"] == path or e["oldPath"] == path]
    stats = _numstat(wt, base, target)
    files = []
    for e in entries:
        add, dele, binary = stats.get(e["path"], (0, 0, False))
        files.append({"path": e["path"], "oldPath": e["oldPath"],
                      "status": STATUS_WORDS.get(e["status"], e["status"]),
                      "additions": add, "deletions": dele, "binary": binary,
                      "large": bool(not path and gitx.is_lockfile(e["path"])),
                      "hash": None})
    if not files:
        return {"base": base, "target": target, "patch": "", "files": []}
    if path:
        f = files[0]
        paths = [":(top,literal)" + p for p in sorted({f["path"], f["oldPath"]})]
    else:
        paths = [":/", *_lock_excludes(entries)]
    # Bytes, so ids hash a non-UTF-8 change as it is (surrogateescape);
    # the page gets the text decoded with replacement.
    raw = gitx.run(wt, [*gitx.PID_CFG, "diff", *gitx.PID_DIFF, base, target, "--", *paths], text=False)
    chunks = gitx.split_patch(raw.decode("utf-8", "surrogateescape"))
    shown_text = {id(ch): ch.encode("utf-8", "surrogateescape").decode("utf-8", "replace")
                  for ch in chunks}
    pairs = gitx.pair_chunks(entries, chunks)
    paired = {id(ch) for _, ch in pairs if ch is not None}
    for f, (e, ch) in zip(files, pairs):
        if ch is None:
            # Left out of the patch (lockfiles): a hash of both blob shas,
            # cheap, and it changes with the file.
            raw_e = f":{e['oldMode']} {e['newMode']} {e['oldBlob']} {e['newBlob']} {e['status']}\t{e['path']}"
            f["hash"] = hashlib.sha1(raw_e.encode("utf-8", "surrogateescape")).hexdigest()
            continue
        # Hashed before the size check, so a large file's hash still
        # changes when it does.
        text = shown_text[id(ch)]
        f["hash"] = hashlib.sha1(text.encode("utf-8", "replace")).hexdigest()
        if not path and len(text.encode("utf-8", "replace")) > LARGE_PATCH:
            f["large"] = True
    # unpaired chunks (not expected) are shown, not identified
    shown = {id(ch) for f, (e, ch) in zip(files, pairs) if ch is not None and not f["large"]}
    kept = [shown_text[id(ch)] for ch in chunks if id(ch) in shown or id(ch) not in paired]
    if not path:
        if any(ch is not None and not _has_hunk(ch) and not gitx.is_lockfile(e["path"])
               and not gitx.is_lockfile(e["oldPath"]) for e, ch in pairs) or _diff_attrs(wt, entries):
            # A header-only chunk (binary, new empty file...) hashes its
            # abbreviated `index` line, and attributes (-diff, binary, a
            # driver) change this patch: ids come from the pinned id patch
            # (gitx.patch_ids, cached) instead.
            by = {u["path"]: u for u in gitx.patch_ids(wt, base, target)}
            for f in files:
                u = by.get(f["path"]) or {}
                f["pid"], f["core"] = u.get("pid"), u.get("core")
        else:
            sizes = gitx.blob_sizes(wt, [b for e in entries for b in (e["oldBlob"], e["newBlob"])])
            for f, u in zip(files, gitx.assign_ids(wt, [pairs], sizes)[0]):
                f["pid"], f["core"] = u["pid"], u["core"]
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


# --- threads --------------------------------------------------------------------

def _obj_type(wt, rev):
    try:
        return gitx.run(wt, ["cat-file", "-t", rev]).strip()
    except gitx.GitError:
        return None


# The thread actions `can` reports and the routes enforce (why_not).
ACTIONS = ("reply", "resolve", "discard", "send", "repin")


def why_not(wt, th, action, held=None, p=None):
    """Why action (one of ACTIONS) doesn't apply to th now; '' when it does.
    held (pin.why_held) and p (th's pin state) are computed when needed and
    not given."""
    tid = th.get("id", "thread")
    if action == "send":
        return store.why_not_send(th)
    if action in ("resolve", "discard") and th.get("status") == "resolved":
        return f"{tid} is already resolved"
    if action == "discard":
        return pin.why_not_discard(wt, th, held, p)
    if action == "repin":
        held = pin.why_held(wt) if held is None else held
        return f"{tid} not repinned: {held}" if held else ""
    return ""  # reply


def thread_view(wt, th, target, base, target_type=None, live=None, held=None):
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
    th["can"] = {a: why_not(wt, th, a, held, th["pin"]["pin"]) or None for a in ACTIONS}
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


def threads_payload(wt, target=None, base=None):
    on_worktree = (target or gitx.WORKTREE) == gitx.WORKTREE
    target = gitx.resolve_rev(wt, target or gitx.WORKTREE)
    target = _verify(wt, target, "target")
    base = _verify(wt, base, "base") if base else (gitx.merge_base(wt) or target)
    ttype = _obj_type(wt, target)
    st = store.Store(wt)
    live = pin.live_targets(wt, target if on_worktree else None)  # one snapshot, not two
    held = pin.why_held(wt)
    threads = [thread_view(wt, th, target, base, ttype, live, held) for th in st.list()]
    return {"wt": wt, "key": st.key, "target": target, "base": base, "threads": threads,
            "others": st.other_reviews()}


def capture_for(wt, path, lines, side, rev=None, base=None):
    """Anchor for a new thread. `rev` is the rev the new-side lines refer to,
    `base` the old side's. A commit either names must belong to the branch
    (the merge-base counts as a base, HEAD as a rev): a thread is on the
    PR's code. Trees (worktree snapshots) pass."""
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
        self._ref_dirs = None   # [(dir, stat)] under refs/heads, refs/tags, refs/remotes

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

    def viewed_rev(self):
        """The viewed history's rev (no git call)."""
        return viewed.rev_at(self.common)

    def _scan_ref_dirs(self):
        # refs/ itself and the watched directories even when missing: a first remote
        # or tag creates its directory there.
        dirs = [os.path.join(self.common, "refs")]
        for top in ("refs/heads", "refs/tags", "refs/remotes", "refs/notes"):
            d = os.path.join(self.common, top)
            dirs.append(d)
            for root, _, _ in os.walk(d):
                if root != d:
                    dirs.append(root)
        return dirs

    def refs_sig(self):
        """stat() of every ref directory (a ref update renames into its
        directory) and packed-refs. The directory list is rescanned only
        when one of their mtimes changes."""
        if self._ref_dirs is not None:
            cur = [(d, self._st(d)) for d, _ in self._ref_dirs]
            if cur == self._ref_dirs:
                return (tuple(cur), self._st(os.path.join(self.common, "packed-refs")))
        self._ref_dirs = [(d, self._st(d)) for d in self._scan_ref_dirs()]
        return (tuple(self._ref_dirs), self._st(os.path.join(self.common, "packed-refs")))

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
                        # The view's base (?baseRef=): every merge-base in
                        # this request is against it.
                        with gitx.using_base(self.qs.get("baseRef") or None):
                            return fn(self, *[unquote(g) for g in mt.groups()])
                if any(rx.match(path) for _, rx, _ in ROUTES):
                    raise ApiError(405, "method not allowed")
                raise ApiError(404, "no such route")
            if method not in ("GET", "HEAD"):
                raise ApiError(405, "method not allowed")
            return self.static(path)
        except ApiError as e:
            self.error(e.code, e.msg, e.data)
        except store.StateError as e:  # a refusal (why_not, pin)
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

@route("GET", r"/api/context")
def r_context(h):
    from .context import context
    wt = h.wt()
    try:
        h.json({"wt": wt, "text": context(wt)})
    except OSError as e:
        raise ApiError(400, str(e)) from e


@route("GET", r"/api/artifacts")
def r_artifacts(h):
    from .artifacts import artifacts
    wt = h.wt()
    name = h.qs.get("name")
    try:
        result = artifacts(wt, name)
    except FileNotFoundError as e:
        raise ApiError(404, str(e)) from e
    h.json(result if name else {"items": result})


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
    h.json({"repo": h.app.repo, "home": h.app.home_wt(wts), "baseRef": gitx.base_ref(h.app.repo), "worktrees": out})


@route("GET", r"/api/refs")
def r_refs(h):
    """Branches to offer as a base, newest first, and the default base."""
    wt = h.wt()
    with gitx.using_base(None):
        default = gitx.base_ref(wt)
    h.json({"wt": wt, "default": default, "baseRef": gitx.base_ref(wt), "refs": gitx.branch_refs(wt)})


@route("GET", r"/api/log")
def r_log(h):
    wt = h.wt()
    mb, found = gitx.merge_base_found(wt)
    commits = gitx.log(wt, mb) if mb else []
    h.json({"wt": wt, "baseRef": gitx.base_ref(wt), "baseFound": found,
            "base": mb, "head": gitx.head(wt), "commits": commits})


def diff_payload(app, wt, qs, review=True):
    """The /api/diff payload for query qs ({mode, from, to, path}); with
    review (and no path), each file's pid and review
    (viewed.review_files). viewedRev is the history's rev."""
    W = gitx.WORKTREE
    mode = qs.get("mode") or "worktree"
    path = qs.get("path") or None
    mb, found = gitx.merge_base_found(wt)
    frm = to = None
    if mode == "commits":
        # The selection as full shas (or "worktree"), so the page can
        # match its graph rows and copy them into the URL.
        frm, to, base, target = commits_view(wt, qs.get("from"), qs.get("to"), mb)
    else:
        base, target = diff_range(app, wt, mode, mb=mb)
    d = build_diff(wt, base, target, path)
    rs = gitx.repo_state(wt)
    if rs and (mode == "worktree" or to == W):
        _mark_unmerged(d["files"], rs["unmerged"])
    d.update(wt=wt, mode=mode, baseRef=gitx.base_ref(wt), baseFound=found, repoState=rs)
    if mode == "commits":
        d.update({"from": frm, "to": to})
    if review and not path:
        fold = viewed.load(wt)
        view = viewed.view_units(wt, mode, base, target, frm=frm, to=to, mb=mb)
        viewed.review_files(wt, d["files"], view, fold, viewed.branch(wt))
        d["viewedRev"] = fold.rev
    else:
        for f in d["files"]:
            f.pop("core", None)
        d["viewedRev"] = viewed.rev_at(gitx.git_common_dir(wt))
    return d


@route("GET", r"/api/diff")
def r_diff(h):
    h.json(diff_payload(h.app, h.wt(), h.qs))


@route("GET", r"/api/graph")
def r_graph(h):
    h.json(viewed.graph_payload(h.wt(), uncommitted=h.qs.get("uncommitted") != "0"))


@route("GET", r"/api/viewed")
def r_viewed(h):
    """The review facts of /api/diff without the patch."""
    d = diff_payload(h.app, h.wt(), h.qs)
    h.json({"wt": d["wt"], "mode": d["mode"], "from": d.get("from"), "to": d.get("to"),
            "rev": d["viewedRev"],
            "files": [{"path": f["path"], "pid": f.get("pid"), "review": f.get("review")}
                      for f in d["files"]]})


_FULL_SHA = re.compile(r"^[0-9a-f]{40}(?:[0-9a-f]{24})?$")
_CLIENT = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def viewed_keys(b):
    """The validated keys of a POST /api/viewed body, deduplicated by
    (path, pid), the entry with a unit winning; else a 400."""
    keys = b.get("keys")
    if not isinstance(keys, list) or not keys:
        raise ApiError(400, "keys must be a non-empty list")
    if len(keys) > MAX_VIEWED_KEYS:
        raise ApiError(400, f"too many keys (max {MAX_VIEWED_KEYS})")
    out = {}
    for k in keys:
        if not isinstance(k, dict):
            raise ApiError(400, "keys must be a non-empty list")
        p, pid, unit = k.get("path"), k.get("pid"), k.get("unit")
        if not isinstance(p, str) or not p or "\0" in p or len(p) > 4096:
            raise ApiError(400, "bad path")
        if not isinstance(pid, str) or not viewed.PID_RE.match(pid):
            raise ApiError(400, f"bad pid {pid!r}"[:120])
        if unit is not None and not (unit == gitx.WORKTREE or
                                     (isinstance(unit, str) and _FULL_SHA.match(unit))):
            raise ApiError(400, f"bad unit {unit!r}"[:120])
        key = (p, pid)
        if key not in out or (unit and not out[key].get("unit")):
            out[key] = {"path": p, "pid": pid, "unit": unit}
    return list(out.values())


def viewed_view(b):
    """The validated {mode, from, to} of a POST /api/viewed body."""
    v = b.get("view")
    if not isinstance(v, dict) or v.get("mode") not in viewed.MODES:
        mode = v.get("mode") if isinstance(v, dict) else v
        raise ApiError(400, f"bad view mode {mode!r}"[:120])
    out = {"mode": v["mode"]}
    for end in ("from", "to"):
        x = v.get(end)
        if x in (None, ""):
            continue
        if not (x == gitx.WORKTREE or (isinstance(x, str) and _FULL_SHA.match(x))):
            raise ApiError(400, f"bad view end {x!r}"[:120])
        out[end] = x
    return out


@route("POST", r"/api/viewed")
def r_viewed_post(h):
    """Body {wt, mark, client, keys: [{path, pid, unit?}], view: {mode,
    from?, to?}, implied?} -> {n0, rev, n}: one mark/unmark event per key."""
    b = h.body_json()
    h.json(write_viewed(h.app, h.wt(b), b))


def write_viewed(app, wt, b):
    """POST /api/viewed's work: validate b, append, publish; {n0, rev, n}."""
    client = b.get("client")
    if not isinstance(client, str) or not _CLIENT.match(client):
        raise ApiError(400, "bad client")
    keys = viewed_keys(b)
    view = viewed_view(b)
    if not isinstance(b.get("mark"), bool):
        raise ApiError(400, "mark must be true or false")
    units = sorted({k["unit"] for k in keys if k["unit"] and k["unit"] != gitx.WORKTREE})
    if units:
        out = gitx.run(wt, ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
                       input="".join(u + "\n" for u in units).encode())
        found = {ln.split()[0] for ln in out.splitlines() if ln.endswith(" commit")}
        for u in units:
            if u not in found:
                raise ApiError(400, f"unknown commit {gitx.short(u)!r} (unit)")
    cu = gitx.commit_units(wt, units) if units else {}
    br = viewed.branch(wt)
    base_ctx = {"branch": br, "wt": os.path.basename(wt.rstrip("/")), "view": view["mode"],
                "from": view.get("from"), "to": view.get("to"),
                "implied": True if b.get("implied") else None}

    def ctx_for(k):
        ctx = dict(base_ctx)
        u = k.get("unit")
        if u:
            ctx["unit"] = u
            c = cu.get(u)
            if c:
                ctx["aid"] = c["aid"]
                for x in c["files"] or ():
                    if x["path"] == k["path"] and x["pid"] == k["pid"]:
                        ctx["core"] = x["core"]
                        break
        return ctx

    op = "mark" if b["mark"] else "unmark"
    n0, rev = viewed.append(wt, op, keys, ctx_for, client)
    app.hub.publish({"type": "changed", "what": "viewed", "rev": rev, "from": n0, "client": client,
                     "keys": [[k["path"], k["pid"], op] for k in keys] if len(keys) <= 500 else None})
    return {"n0": n0, "rev": rev, "n": len(keys)}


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
    h.json(threads_payload(wt, h.qs.get("target") or None, h.qs.get("base") or None))


def _after_write(h, wt, th, code=200):
    h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    target = h.qs.get("target")
    try:
        tgt = gitx.resolve_rev(wt, target or gitx.WORKTREE)
        mb = gitx.merge_base(wt) or tgt
        th = thread_view(wt, th, tgt, mb, _obj_type(wt, tgt))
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
            why = why_not(wt, th, action)
            if why:
                raise store.StateError(why)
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
    out = pin.auto_repin(store.Store(wt), "user")
    if out["repinned"]:
        h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    h.json(out)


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
    live = pin.live_targets(wt)
    cleared = []
    with st.lock():
        for th in st.list():
            if th.get("broken") or th.get("status") != "open":
                continue
            p = pin.pin_of(wt, th, live)
            if p == "lost" and not why_not(wt, th, "discard", held, p):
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
    sent = []
    with st.lock():
        for th in st.list():
            if not why_not(wt, th, "send"):
                st.apply({"op": "event", "event": "sent", "thread": th["id"]}, "user")
                sent.append(th["id"])
    if sent:
        h.app.hub.publish({"type": "changed", "what": "threads", "wt": wt})
    h.json({"sent": sent})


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

        def replay(after):
            """Send the history's events after rev `after` as one viewed
            event (no client: every page applies them), keys from the
            fold's tail when it has them; returns the rev sent up to."""
            vfold = viewed.load_at(w.common)
            if vfold.rev <= after:
                return after
            evs = vfold.since(after)
            keys = ([[p, pid, op] for _, op, p, pid in evs]
                    if evs is not None and len(evs) <= 500 else None)
            emit({"type": "changed", "what": "viewed", "rev": vfold.rev, "from": after + 1, "keys": keys})
            return vfold.rev

        h.wfile.write(b"retry: 3000\n\n")
        vrev = w.viewed_rev()
        emit({"type": "hello", "wt": wt, "viewedRev": vrev})
        gsig, tsig, rsig = w.git_sig(), w.threads_sig(), w.refs_sig()
        poll = h.app.poll
        next_poll = time.monotonic() + poll
        last_write = time.monotonic()
        while not getattr(h.server, "stopping", False):
            timeout = max(0.0, next_poll - time.monotonic())
            try:
                ev = q.get(timeout=timeout)
                if ev.get("type") == "changed" and ev.get("what") == "viewed":
                    # The history is repo-wide; each rev goes out once per
                    # stream (the poll below may have sent it already), and
                    # in order: an event that does not follow on from what
                    # the stream sent (another process's write the poll has
                    # not seen yet, or two writers publishing out of order)
                    # goes out as a replay of everything since, from the log.
                    if isinstance(ev.get("rev"), int) and ev["rev"] > vrev:
                        frm = ev.get("from")
                        if isinstance(frm, int) and frm <= vrev + 1:
                            vrev = ev["rev"]
                            emit(ev)
                        else:
                            vrev = replay(vrev)
                        last_write = time.monotonic()
                    continue
                ewt = ev.get("wt")
                if not ewt or _norm(ewt) == want:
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
            r = w.refs_sig()
            if r != rsig:
                rsig = r
                emit({"type": "changed", "what": "refs", "wt": wt})
                last_write = time.monotonic()
            if viewed.rev_at(w.common) > vrev:
                # Written by another process (or before the hub event got here).
                vrev = replay(vrev)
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
    """Bound (not yet serving) Server; `.app.hub` is the Hub. Port 0 picks a free port."""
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
