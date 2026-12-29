"""Review thread storage. Standard library only.

One Markdown file per thread at
<worktree>/project/reviews/<key>/threads/T-NNN-slug.md, mirrored to
$DECK_ARCHIVE_DIR (default ~/.local/share/deck/archive)/<worktree-dir>/<key>/threads/.
Every write goes through Store.apply(op, author) under an flock on
<git-common-dir>/deck.lock and replaces the file atomically.
"""
import contextlib
import fcntl
import hashlib
import json
import os
import re
import tempfile
import threading
from pathlib import Path
from datetime import datetime, timezone

from . import gitx, legacy

# legacy: ask-answer, ask-fix and late came from removed background
# jobs; still read (and accepted) so old thread files load.
EVENTS = ("sent", "resolve", "reopen", "ask-answer", "ask-fix", "repin", "late")  # legacy: sent, ask-*, late
# Who writes: the person at the page, or any agent. Older files say "claude".
USER, AGENT = "user", "agent"
LEGACY_AUTHORS = {"claude": AGENT}
STATUSES = ("open", "resolved")
RES_KINDS = ("manual", "code-change", "answered", "wontfix", "discarded")
AUTHOR_RE = re.compile(r"^[\w.@+-]+$")
# legacy: [run: R-n] tags came from removed background jobs: read and kept.
HEADER_RE = re.compile(r"^## (c\d+) · (\S+) · (\S+Z)((?: \[(?:event|run): [\w-]+\])*)$")  # legacy: run
TAG_RE = re.compile(r" \[(event|run): ([\w-]+)\]")  # legacy: run
ESC_RE = re.compile(r"^(\\*)## c\d")
UNESC_RE = re.compile(r"^\\(\\*## c\d)")
FENCE_RE = re.compile(r"^(`{3,}|~{3,})")
THREAD_FILE_RE = re.compile(r"^(T-\d{3,})(?:-[\w.-]*)?\.md$")
ID_RE = re.compile(r"^T-\d{3,}$")
# claude_session and claude_job_session are legacy: never written, kept in
# place so old files don't reorder on their next write.
KEY_ORDER = ("id", "status", "path", "scope", "side", "lines", "commit", "start", "subject", "dirty", "src", "binary",
             "snippet", "before", "after", "resolution", "claude_session", "claude_job_session", "created")
ANCHOR_KEYS = ("path", "scope", "side", "lines", "commit", "start", "subject", "dirty", "src", "binary", "snippet", "before", "after")
NON_FM = ("comments", "file", "broken", "error", "problems", "waitingOn", "intent", "lastAuthor")
_RAW_OK = re.compile(r"^[A-Za-z0-9_./@+~-][A-Za-z0-9_./@+~:-]*$")
LANGS = {".go": "go", ".py": "python", ".js": "js", ".ts": "ts", ".vue": "vue",
         ".md": "markdown", ".sql": "sql", ".sh": "sh", ".json": "json",
         ".yaml": "yaml", ".yml": "yaml", ".css": "css", ".html": "html"}


class StoreError(Exception):
    pass


class ParseError(StoreError):
    pass


class StateError(StoreError):
    """A refusal: the action does not apply to the thread as it now stands
    (resolving a resolved thread, pins held mid-rebase): usually
    a stale view or a repeated click. The server answers 409 with `data`."""

    def __init__(self, msg, data=None):
        super().__init__(msg)
        self.data = data or {}


# Locks this thread holds, by lock path, with their depth: Store.lock is
# reentrant within a thread, so a caller can hold it across a check and the
# apply calls that act on it (flock would deadlock on a second fd).
_held = threading.local()


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- front matter ------------------------------------------------------------

def dump_value(v):
    """One front-matter value: a plain scalar string when safe, else one-line JSON."""
    if isinstance(v, str) and _RAW_OK.match(v):
        try:
            json.loads(v)
        except ValueError:
            return v
    return json.dumps(v, ensure_ascii=False)


def parse_value(s):
    """Inverse of dump_value: json.loads, falling back to the raw string."""
    s = s.strip()
    try:
        return json.loads(s)
    except ValueError:
        return s


def parse_front_matter(lines):
    """lines between the --- markers -> dict. Raises ParseError."""
    fm = {}
    for n, line in enumerate(lines, 2):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        k, sep, v = line.partition(":")
        if not sep or not re.match(r"^[A-Za-z_][\w-]*$", k):
            raise ParseError(f"line {n}: expected 'key: value', got {line!r}")
        fm[k] = parse_value(v)
    return fm


# --- body escaping -----------------------------------------------------------

def escape_body(body):
    """Prefix a backslash to body lines that could pass for a comment header."""
    return "\n".join("\\" + l if ESC_RE.match(l) else l for l in body.split("\n"))


def unescape_body(body):
    return "\n".join(UNESC_RE.sub(r"\1", l) for l in body.split("\n"))


def _clean_body(body):
    lines = (body or "").replace("\r\n", "\n").split("\n")
    lines = [l.rstrip() for l in lines]
    while lines and not lines[0]:
        lines.pop(0)
    while lines and not lines[-1]:
        lines.pop()
    return "\n".join(lines)


# --- thread files --------------------------------------------------------------

def parse_thread(text):
    """Thread file text -> dict of front-matter fields plus 'comments'. Raises ParseError.

    Comment headers are recognized outside code fences before the first
    comment (the display block) and on every line after it (bodies are
    escaped on write, so they can't contain a header).
    """
    lines = text.replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        raise ParseError("line 1: missing front matter '---'")
    try:
        close = next(i for i in range(1, len(lines)) if lines[i].strip() == "---")
    except StopIteration:
        raise ParseError("front matter is not closed with '---'")
    th = parse_front_matter(lines[1:close])
    comments, cur, fence = [], None, None
    for n, line in enumerate(lines[close + 1:], close + 2):
        if cur is None:
            m = FENCE_RE.match(line)
            if fence:
                if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) \
                        and not line[len(m.group(1)):].strip():
                    fence = None
                continue
            if m:
                fence = m.group(1)
                continue
        h = HEADER_RE.match(line)
        if h:
            events, run = [], None
            for kind, val in TAG_RE.findall(h.group(4)):
                if kind == "event":
                    events.append(val)
                else:
                    run = val  # legacy
            cur = {"id": h.group(1), "author": LEGACY_AUTHORS.get(h.group(2), h.group(2)), "at": h.group(3),
                   "events": events, "run": run, "_body": []}
            comments.append(cur)
        elif re.match(r"^## c\d", line):
            # Written bodies are escaped, so this is a hand edit gone wrong.
            raise ParseError(f"line {n}: malformed comment header {line!r}")
        elif cur is not None:
            cur["_body"].append(line)
    if fence:
        raise ParseError("unclosed code fence before the first comment")
    for c in comments:
        c["body"] = unescape_body(_clean_body("\n".join(c.pop("_body"))))
    res = th.get("resolution")
    if isinstance(res, dict) and res.get("by") in LEGACY_AUTHORS:
        th["resolution"] = {**res, "by": LEGACY_AUTHORS[res["by"]]}
    th["comments"] = comments
    return th


def _fence_for(lines):
    n = 3
    for l in lines:
        m = re.match(r"^(`{3,})", l)
        if m:
            n = max(n, len(m.group(1)) + 1)
    return "`" * n


def dump_thread(th):
    """Thread dict -> file text. Derived and runtime keys are not written."""
    keys = [k for k in KEY_ORDER if k in th] + sorted(
        k for k in th if k not in KEY_ORDER and k not in NON_FM)
    out = ["---"]
    for k in keys:
        if th[k] is None and k not in ("id", "status"):
            continue
        out.append(f"{k}: {dump_value(th[k])}")
    out += ["---", ""]
    snip = th.get("snippet")
    # No display copy for a binary file: an anchor captured now has no
    # snippet, and one from before deck knew binaries holds raw bytes.
    if (isinstance(snip, list) and th.get("path") and not th.get("binary")
            and not gitx.is_binary("\n".join(map(str, snip)))):
        ext = os.path.splitext(th["path"])[1]
        lines = th.get("lines") or []
        rng = f"{lines[0]}-{lines[-1]}" if lines else ""
        commit = gitx.short(th.get("commit"))
        fence = _fence_for(snip)
        out.append(f"{fence}{LANGS.get(ext, '')} {th['path']}:{rng} @ {commit}"
                   f"  (display copy; front matter is authoritative)")
        out += [str(s) for s in snip]
        out += [fence, ""]
    for c in th.get("comments", []):
        tags = "".join(f" [event: {e}]" for e in c.get("events") or [])
        if c.get("run"):  # legacy
            tags += f" [run: {c['run']}]"  # legacy
        out.append(f"## {c['id']} · {c['author']} · {c['at']}{tags}")
        body = escape_body(_clean_body(c.get("body", "")))
        if body:
            out.append(body)
        out.append("")
    return "\n".join(out)


# --- derived state ---------------------------------------------------------------

def _bookkeeping(c):
    ev = set(c.get("events") or [])
    return ("repin" in ev or "late" in ev  # legacy: late
            or (bool(ev) and ev <= {"resolve", "reopen"} and not c.get("body")))


def derive(th):
    """Add derived fields in place: lastAuthor, waitingOn, intent. Returns th."""
    cs = th.get("comments") or []
    # Bookkeeping doesn't change whose turn it is: a repin, or a bare
    # resolve or reopen (nothing said), so an undone resolve gives the turn
    # back to whoever had it. A late reply (legacy: written by a removed
    # background job that started before the user's newer comment) answered
    # an older state of the thread, so the newer comment still waits.
    talk = [c for c in cs if not _bookkeeping(c)]
    last = talk[-1]["author"] if talk else None
    th["lastAuthor"] = last
    if th.get("status") == "resolved" or not cs:
        th["waitingOn"] = "none"
    else:
        th["waitingOn"] = "user" if last == AGENT else AGENT
    first = cs[0]["body"] if cs else ""
    q = "??" in first or first.rstrip().endswith("?")
    th["intent"] = "question" if q else "change"
    return th


def first_line(th, n=70):
    """The first line of th's first non-empty comment, cut to n chars."""
    for c in th.get("comments") or []:
        if c.get("body"):
            line = c["body"].split("\n", 1)[0]
            return line if len(line) <= n else line[:n - 3] + "..."
    return ""


def lint(th):
    """Problems in a parsed thread (list of strings); empty when clean."""
    p = []
    if not ID_RE.match(str(th.get("id", ""))):
        p.append(f"bad or missing id {th.get('id')!r}")
    if th.get("status") not in STATUSES:
        p.append(f"bad status {th.get('status')!r}")
    if th.get("scope") == "commit":
        for key in ("commit", "start"):
            if key == "start" and key not in th:
                continue
            if not re.fullmatch(r"[0-9a-f]{40}(?:[0-9a-f]{24})?", str(th.get(key))):
                p.append(f"bad {key} revision")
        if th.get("path") or th.get("side", "new") != "new":
            p.append("commit discussion has a path or side")
    elif not isinstance(th.get("path"), str) or not th.get("path"):
        p.append("missing path")
    if th.get("side", "new") not in ("new", "old"):
        p.append(f"bad side {th.get('side')!r}")
    ln = th.get("lines")
    if th.get("scope") is not None:
        if th["scope"] not in ("file", "folder", "commit") or ln is not None:
            p.append("invalid path scope or unexpected lines")
    elif not (isinstance(ln, list) and len(ln) == 2 and all(isinstance(x, int) for x in ln)
            and 1 <= ln[0] <= ln[1]):
        p.append(f"bad lines {ln!r}")
    for k in ("snippet", "before", "after"):
        if k in th and not (isinstance(th[k], list) and all(isinstance(x, str) for x in th[k])):
            p.append(f"{k} must be a list of strings")
    r = th.get("resolution")
    if th.get("status") == "resolved":
        if not isinstance(r, dict):
            p.append("resolved thread has no resolution")
        elif r.get("kind") not in RES_KINDS:
            p.append(f"bad resolution kind {r.get('kind')!r}")
    seen = set()
    for i, c in enumerate(th.get("comments") or [], 1):
        if c["id"] in seen:
            p.append(f"duplicate comment id {c['id']}")
        seen.add(c["id"])
        for e in c["events"]:
            if e not in EVENTS:
                p.append(f"{c['id']}: unknown event {e!r}")
    if not th.get("comments"):
        p.append("no comments")
    return p


def slugify(path, n=40):
    base = os.path.splitext(path or "")[0].lower()
    s = re.sub(r"[^a-z0-9]+", "-", base).strip("-")
    if len(s) > n:  # keep the tail, but don't start mid-word ("ackages-app-...")
        tail = s[-n:]
        cut = tail.find("-") if s[-n - 1] != "-" else -1
        s = tail[cut + 1:] if cut >= 0 else tail
    return s.strip("-") or "thread"


@contextlib.contextmanager
def flock(path):
    """Exclusive fcntl.flock on path (created if missing), reentrant per
    thread and path. Store.lock and the viewed history (deck.viewed) both
    use <git-common-dir>/deck.lock."""
    held = _held.__dict__.setdefault("depth", {})
    if held.get(path):
        held[path] += 1
        try:
            yield
        finally:
            held[path] -= 1
        return
    fd = os.open(path, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        held[path] = 1
        try:
            yield
        finally:
            held[path] = 0
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def branch_key(branch):
    """A folder name for branch: '/' -> '__'. An underscore that could be read
    as part of one is escaped, so feat/x and feat__x differ."""
    s = re.sub(r"%(?=5F|25)", "%25", branch)
    return re.sub(r"(?<=[_/])_|_(?=[_/])", "%5F", s).replace("/", "__")


def key_branch(key):
    """The branch of a branch_key."""
    return key.replace("__", "/").replace("%5F", "_").replace("%25", "%")


def review_key(wt):
    """branch_key of the branch, or the worktree dir name when detached.

    A rebase stop or a bisect detaches HEAD; the branch being rebased or
    bisected is used then, so threads don't vanish mid-rebase."""
    b = gitx.current_branch(wt) or paused_branch(wt)
    if b:
        return branch_key(b)
    return os.path.basename(gitx.toplevel(wt).rstrip("/"))


def paused_branch(wt, gitdir=None):
    """Branch of an in-progress rebase/bisect in this worktree, or None.
    gitdir: the worktree's git dir, when the caller has it."""
    try:
        gitdir = gitdir or gitx.git_dir(wt)
    except gitx.GitError:
        return None
    for name in ("rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"):
        try:
            with open(os.path.join(gitdir, name), encoding="utf-8") as f:
                ref = f.read().strip()
        except (OSError, gitx.GitError):
            continue
        if ref.startswith("refs/heads/"):
            return ref[len("refs/heads/"):]
        if name == "BISECT_START" and ref and not re.fullmatch(r"[0-9a-f]{40,64}", ref):
            return ref
    return None


_paused_branch = paused_branch  # old name


def archive_root():
    return os.environ.get("DECK_ARCHIVE_DIR") or os.path.join(legacy.user_dir("share"), "archive")


def atomic_write(path, text):
    """Write text to path via a fsynced temp file in the same dir and os.replace."""
    d = os.path.dirname(path)
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".deck-", suffix=".tmp", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    with contextlib.suppress(OSError):
        dfd = os.open(d, os.O_RDONLY)
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)


def ignore_local(wt, *rules):
    """Exclude only Deck's own paths. Called under the common deck.lock."""
    missing = [p for p in rules if not gitx.ok(wt, ["check-ignore", "-q", p])]
    if not missing:
        return
    exclude = Path(gitx.git_common_dir(wt)) / "info" / "exclude"
    exclude.parent.mkdir(exist_ok=True)
    if exclude.is_symlink() or exclude.parent.is_symlink():
        raise StoreError("Git info/exclude must be local")
    existing = exclude.read_text(errors="replace").splitlines() if exclude.exists() else []
    new = ["/" + p for p in missing if "/" + p not in existing]
    if new:
        with exclude.open("a") as out:
            out.write("\n" + "".join(line + "\n" for line in new))
    for p in missing:
        if not gitx.ok(wt, ["check-ignore", "-q", p]):
            raise StoreError(f"Ignore /{p} before writing private files")


class Store:
    """Threads of one worktree's review. Store(wt, key=None)."""

    def __init__(self, wt, key=None):
        self.wt = gitx.toplevel(wt)
        self.key = key or review_key(self.wt)
        self.common = gitx.git_common_dir(self.wt)
        self.dir = os.path.join(self.wt, "project", "reviews", self.key)
        self._adopt_shared()
        self.threads_dir = os.path.join(self.dir, "threads")
        # The repo is part of the name: two can have folders of the same name.
        name, repo = os.path.basename(self.wt), hashlib.sha256(self.common.encode()).hexdigest()[:8]
        self.archive_dir = os.path.join(archive_root(), f"{name}-{repo}", self.key)
        self._old_archive = os.path.join(archive_root(), name, key_branch(self.key).replace("/", "__"))
        self.lock_path = legacy.lock_path(self.common)

    def _adopt_shared(self):
        """Threads of feat__x were kept as feat/x's. Take them, unless that
        branch exists: then nobody can tell whose they are."""
        branch = key_branch(self.key)
        old = os.path.join(os.path.dirname(self.dir), branch.replace("/", "__"))
        if old == self.dir or os.path.exists(self.dir) or not os.path.isdir(old):
            return
        if not gitx.ok(self.wt, ["show-ref", "--verify", "--quiet", "refs/heads/" + key_branch(os.path.basename(old))]):
            with contextlib.suppress(OSError):
                os.rename(old, self.dir)

    # -- locking --
    def lock(self):
        """Exclusive flock on <git-common-dir>/deck.lock (shared by all worktrees).

        Reentrant within a thread: hold it around a read, a check and the
        apply calls that depend on it, so no other writer gets in between."""
        return flock(self.lock_path)

    # -- reading --
    def _files(self, d=None):
        d = d or self.threads_dir
        try:
            names = os.listdir(d)
        except FileNotFoundError:
            return []
        res = []
        for n in names:
            m = THREAD_FILE_RE.match(n)
            if m:
                res.append((m.group(1), os.path.join(d, n)))
        return sorted(res, key=lambda x: (int(x[0][2:]), x[1]))

    def other_reviews(self):
        """Reviews kept in this worktree under other keys (threads are
        keyed per branch, review_key): [{key, branch, threads}] for each
        with a thread file, by key. For a detached key, branch is the
        directory name."""
        root = os.path.dirname(self.dir)
        try:
            keys = sorted(os.listdir(root))
        except OSError:
            return []
        out = []
        for k in keys:
            n = len(self._files(os.path.join(root, k, "threads"))) if k != self.key else 0
            if n:
                out.append({"key": k, "branch": key_branch(k), "threads": n})
        return out

    def path_of(self, tid):
        """File path of thread tid, or None."""
        for i, p in self._files():
            if i == tid:
                return p
        return None

    def read_file(self, path):
        """Parse one thread file -> derived thread dict, or a broken row
        {id, file, broken: True, error, problems} when it does not parse or
        lint() finds a problem: a hand edit that left `lines: [10, oops` or
        `status: opne` is not a thread anyone can place, count or filter."""
        fid = THREAD_FILE_RE.match(os.path.basename(path))
        fid = fid.group(1) if fid else os.path.basename(path)
        try:
            with open(path, encoding="utf-8") as f:
                th = parse_thread(f.read())
        except (OSError, UnicodeDecodeError, ParseError) as e:
            return {"id": fid, "file": path, "broken": True, "error": str(e), "problems": [str(e)]}
        probs = lint(th)
        if probs:
            return {"id": fid, "file": path, "broken": True, "error": "; ".join(probs), "problems": probs}
        th["file"] = path
        th["broken"] = False
        return derive(th)

    def list(self):
        """All threads, by id; a file that does not parse or lint appears as a broken row."""
        return [self.read_file(p) for _, p in self._files()]

    def get(self, tid):
        """One thread dict (derived), or None. May be a broken row."""
        p = self.path_of(tid)
        return self.read_file(p) if p else None

    def check(self):
        """Lint every thread file: [{id, file, problems: [str]}] for files with problems."""
        res, ids = [], {}
        for fid, p in self._files():
            th = self.read_file(p)
            probs = list(th.get("problems") or [])
            if not th.get("broken") and th.get("id") != fid:
                probs.append(f"file name says {fid} but id is {th.get('id')}")
            ids.setdefault(fid, []).append(p)
            if len(ids[fid]) == 2:
                probs.append(f"duplicate id {fid}: {ids[fid][0]}")
            if probs:
                res.append({"id": fid, "file": p, "problems": probs})
        return res

    # -- writing --
    def _next_id(self):
        hi = 0
        for d in (self.threads_dir, os.path.join(self.archive_dir, "threads"), os.path.join(self._old_archive, "threads")):
            for tid, _ in self._files(d):
                hi = max(hi, int(tid[2:]))
        return f"T-{hi + 1:03d}"

    def _write(self, path, th):
        text = dump_thread(th)
        if not os.path.isdir(self.threads_dir):
            ignore_local(self.wt, "project/reviews/")
        atomic_write(path, text)
        dst = os.path.join(self.archive_dir, "threads", os.path.basename(path))
        try:
            atomic_write(dst, text)
        except OSError:
            pass  # the archive is a best-effort mirror

    def apply(self, op, author, at=None):
        """The single write path. Applies one op under the lock; returns the thread.

        op = {"op": name, ...}:
          create   path, lines, body, side?, anchor? (fields from anchor.capture)
          comment  thread, body, events?, run?
          resolve  thread, kind, commit?, body?, run?
          reopen   thread, body?
          repin    thread, anchor (fields from anchor.capture), body?, run?

        run (legacy) tags a comment with a background job id; nothing sends it now.
        """
        if not isinstance(author, str) or not AUTHOR_RE.match(author):
            raise StoreError(f"bad author {author!r}")
        author = LEGACY_AUTHORS.get(author, author)
        name = op.get("op")
        at = at or now_iso()
        with self.lock():
            if name == "create":
                return self._create(op, author, at)
            tid = op.get("thread")
            path = self.path_of(tid) if tid else None
            if not path:
                raise StoreError(f"no thread {tid!r}")
            th = self.read_file(path)
            if th.get("broken"):
                raise StoreError(f"{tid} is broken: {th['error']}")
            for k in NON_FM:
                if k != "comments":
                    th.pop(k, None)
            if name == "comment":
                body = _clean_body(op.get("body"))
                if not body:
                    raise StoreError("empty comment")
                self._append(th, author, at, body, op.get("events") or [], op.get("run"))
            elif name == "resolve":
                kind = op.get("kind", "manual")
                if kind not in RES_KINDS:
                    raise StoreError(f"bad resolution kind {kind!r}")
                if th.get("status") == "resolved":
                    raise StateError(f"{tid} is already resolved")
                c = self._append(th, author, at, _clean_body(op.get("body")), ["resolve"], op.get("run"))
                th["status"] = "resolved"
                th["resolution"] = {"by": author, "kind": kind, "commit": op.get("commit"),
                                    "comment": c["id"], "at": at}
            elif name == "reopen":
                if th.get("status") != "resolved":
                    raise StateError(f"{tid} is already open")
                self._append(th, author, at, _clean_body(op.get("body")), ["reopen"], op.get("run"))
                th["status"] = "open"
                th.pop("resolution", None)
            elif name == "repin":
                anc = op.get("anchor") or {}
                if not anc.get("path") or not anc.get("lines"):
                    raise StoreError("repin needs an anchor with path and lines")
                for k in ANCHOR_KEYS:
                    th.pop(k, None)
                    if k in anc:
                        th[k] = anc[k]
                self._append(th, author, at, _clean_body(op.get("body")), ["repin"], op.get("run"))
            else:
                raise StoreError(f"unknown op {name!r}")
            self._write(path, th)
            return self.read_file(path)

    def _append(self, th, author, at, body, events, run):
        for e in events:
            if e not in EVENTS:
                raise StoreError(f"unknown event {e!r}")
        if run is not None and not re.match(r"^[\w-]+$", str(run)):  # legacy
            raise StoreError(f"bad run id {run!r}")
        n = max([int(c["id"][1:]) for c in th["comments"]] + [0]) + 1
        c = {"id": f"c{n}", "author": author, "at": at, "events": list(events),
             "run": run, "body": body}
        th["comments"].append(c)
        return c

    def _create(self, op, author, at):
        body = _clean_body(op.get("body"))
        if not body:
            raise StoreError("a new thread needs a comment body")
        anchor = dict(op.get("anchor") or {})
        anchor.setdefault("path", op.get("path"))
        anchor.setdefault("side", op.get("side", "new"))
        anchor.setdefault("lines", op.get("lines"))
        if not anchor.get("path") and anchor.get("scope") != "commit":
            raise StoreError("create needs a path")
        ln = anchor.get("lines")
        if isinstance(ln, list) and len(ln) == 1:
            anchor["lines"] = [ln[0], ln[0]]
        tid = self._next_id()
        th = {"id": tid, "status": "open"}
        for k in ANCHOR_KEYS:
            if k in anchor:
                th[k] = anchor[k]
        th["created"] = at
        th["comments"] = []
        self._append(th, author, at, body, op.get("events") or [], op.get("run"))
        probs = [p for p in lint(th) if p != "no comments"]
        if probs:
            raise StoreError("; ".join(probs))
        slug = anchor.get("path") or "commit-" + gitx.short(anchor.get("commit"))
        path = os.path.join(self.threads_dir, f"{tid}-{slugify(slug)}.md")
        self._write(path, th)
        return self.read_file(path)

    def _archived(self):
        """[(id, path)] of this repo's backups. Older ones didn't name the
        repo: those count when it has the commit they were made on."""
        new = self._files(os.path.join(self.archive_dir, "threads"))
        have = {tid for tid, _ in new}
        for tid, p in self._files(os.path.join(self._old_archive, "threads")):
            commit = None if tid in have else self.read_file(p).get("commit")
            if commit and gitx.exists(self.wt, commit):
                new.append((tid, p))
        return new

    def has_archive(self):
        return bool(self._archived())

    def restore(self, overwrite=False):
        """Copy archived thread files back into threads/; returns the restored ids."""
        done = []
        with self.lock():
            have = {i: p for i, p in self._files()}
            for tid, p in self._archived():
                if tid in have and not overwrite:
                    continue
                dst = have.get(tid) or os.path.join(self.threads_dir, os.path.basename(p))
                if not os.path.isdir(self.threads_dir):
                    ignore_local(self.wt, "project/reviews/")
                with open(p, encoding="utf-8") as f:
                    atomic_write(dst, f.read())
                done.append(tid)
        return done


def open_store(wt, key=None):
    """Store for worktree wt (key defaults to review_key(wt))."""
    return Store(wt, key)
