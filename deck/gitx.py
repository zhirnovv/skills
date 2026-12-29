"""Small git helpers for deck. Standard library only.

Every call runs `git` with GIT_OPTIONAL_LOCKS=0 so read-only commands never
refresh (rewrite) the real index. Nothing here changes a worktree's index,
HEAD or refs; snapshot() works on a temp copy of the index.
"""
import hashlib
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from collections import OrderedDict

from deck import legacy

# Branch names tried (on the base remote, then locally) when its HEAD names nothing.
BASE_BRANCHES = ("main", "master")
WORKTREE = "worktree"  # pseudo-rev: the snapshot() tree of the working tree

_BASE_ENV = {
    "GIT_OPTIONAL_LOCKS": "0",
    "GIT_TERMINAL_PROMPT": "0",
    "LC_ALL": "C",
}
# Keep user config from changing output we parse.
_CFG = ["-c", "core.quotepath=false", "-c", "color.ui=false",
        "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false",
        "-c", "diff.external=", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"]


class GitError(Exception):
    def __init__(self, args, code, stderr):
        super().__init__(f"git {' '.join(args)} failed ({code}): {stderr.strip()}")
        self.args_ = args
        self.code = code
        self.stderr = stderr


def timeout():
    """Seconds a Git command may take before it counts as stuck."""
    try:
        return max(1.0, float(os.environ.get("DECK_GIT_TIMEOUT") or 60))
    except ValueError:
        return 60.0


_live = set()  # running Git processes, so a stopping server leaves none behind


def _kill(p):
    """End p and what it started (a filter, a hook): they share its session."""
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass


def kill_running():
    for p in list(_live):
        _kill(p)


def _git(cmd, cwd, env, input, args):
    """(exit code, stdout, stderr). A command that hangs (a stuck filter or
    file system) is killed with its children and raises GitError."""
    limit = timeout()
    p = subprocess.Popen(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                         stdin=subprocess.PIPE if input is not None else None, start_new_session=True)
    _live.add(p)
    try:
        out, err = p.communicate(input, timeout=limit)
        return p.returncode, out, err
    except subprocess.TimeoutExpired:
        raise GitError(args, "timeout", f"no answer after {limit:g} s") from None
    finally:
        if p.returncode is None:
            _kill(p)
            p.communicate()
        _live.discard(p)


def run(wt, args, *, env=None, input=None, check=True, text=True, errors="replace"):
    """Run `git args` in wt; return stdout (str, or bytes when text=False).
    errors: how undecodable bytes are decoded ("surrogateescape" keeps
    them, for text that is hashed)."""
    e = dict(os.environ)
    e.update(_BASE_ENV)
    if env:
        e.update(env)
    code, stdout, stderr = _git(["git", *_CFG, *args], wt, e, input, args)
    if check and code != 0:
        err = stderr.decode("utf-8", "replace")
        if "not a git repository" in err:
            _COMMON.pop(os.path.realpath(wt), None)  # the path is no repo now
        raise GitError(args, code, err)
    return stdout.decode("utf-8", errors) if text else stdout


def ok(wt, args):
    """True when `git args` exits 0."""
    try:
        run(wt, args)
        return True
    except GitError:
        return False


# --- repo layout -----------------------------------------------------------

def toplevel(wt):
    """Absolute path of the worktree root containing wt."""
    return run(wt, ["rev-parse", "--show-toplevel"]).strip()


# realpath(wt) -> (sig, common dir, git dir), sig being the stat of
# wt/.git (a repo re-created at the path has another); dropped when a git
# call there says it is not a repository.
_COMMON = {}


def _git_sig(wt):
    try:
        st = os.stat(os.path.join(wt, ".git"))
        return (st.st_ino, st.st_mtime_ns)
    except OSError:
        return None


def _dirs(wt):
    key = os.path.realpath(wt)
    sig = _git_sig(wt)
    hit = _COMMON.get(key)
    if hit is None or hit[0] != sig:
        out = run(wt, ["rev-parse", "--git-common-dir", "--absolute-git-dir"]).splitlines()
        hit = (sig, os.path.abspath(os.path.join(wt, out[0].strip())), out[1].strip())
        if len(_COMMON) > 256:
            _COMMON.clear()
        _COMMON[key] = hit
    return hit[1:]


def git_common_dir(wt):
    """Absolute git common dir (shared by all worktrees of a repo). Cached
    per worktree path, checked by a stat of wt/.git (no git call); the
    entry is dropped when a git call there says it is not a repository."""
    return _dirs(wt)[0]


def main_worktree(wt):
    """The main worktree of the repo wt belongs to (for a bare repo, its git dir)."""
    d = git_common_dir(wt)
    return os.path.realpath(os.path.dirname(d) if os.path.basename(d) == ".git" else d)


def git_dir(wt):
    """Absolute per-worktree git dir (cached like git_common_dir)."""
    return _dirs(wt)[1]


def git_path(wt, name):
    """Absolute path of a per-worktree git file (e.g. 'index', 'HEAD')."""
    p = run(wt, ["rev-parse", "--git-path", name]).strip()
    return os.path.abspath(os.path.join(wt, p))


# Files git leaves in a worktree's git dir while an operation is stopped
# half way, in the order repo_state checks them.
_PAUSED = (("rebase-merge", "rebase"), ("rebase-apply/rebasing", "rebase"),
           ("rebase-apply/applying", "am"), ("MERGE_HEAD", "merge"),
           ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert"),
           ("BISECT_START", "bisect"))


def repo_state(wt):
    """The operation stopped half way in wt, or None:
    {op: 'rebase'|'am'|'merge'|'cherry-pick'|'revert'|'bisect'|'conflict',
    branch, unmerged: [paths]}. branch is the branch a rebase is rewriting
    or a bisect started from (HEAD is detached meanwhile), else None;
    'conflict' is unmerged index entries with no operation file (e.g. a
    conflicted `git stash pop`)."""
    gd = run(wt, ["rev-parse", "--absolute-git-dir"]).strip()
    op = next((word for name, word in _PAUSED if os.path.exists(os.path.join(gd, name))), None)
    toks = run(wt, ["ls-files", "-u", "-z"]).split("\0")
    unmerged = sorted({t.split("\t", 1)[1] for t in toks if "\t" in t})
    if not op and not unmerged:
        return None
    branch = None
    for name in ("rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"):
        try:
            with open(os.path.join(gd, name), encoding="utf-8") as f:
                ref = f.read().strip()
        except OSError:
            continue
        if ref.startswith("refs/heads/"):
            branch = ref[len("refs/heads/"):]
        elif name == "BISECT_START" and ref and not re.fullmatch(r"[0-9a-f]{40,64}", ref):
            branch = ref  # bisect records the branch name bare, or a sha when detached
        break
    return {"op": op or "conflict", "branch": branch, "unmerged": unmerged}


def list_worktrees(repo):
    """Worktrees of repo: [{path, head, branch (short or None), detached, bare}]."""
    out = run(repo, ["worktree", "list", "--porcelain"])
    res, cur = [], None
    for line in out.splitlines() + [""]:
        if not line:
            if cur:
                res.append(cur)
            cur = None
            continue
        k, _, v = line.partition(" ")
        if k == "worktree":
            cur = {"path": v, "head": None, "branch": None, "detached": False, "bare": False}
        elif cur is None:
            continue
        elif k == "HEAD":
            cur["head"] = v
        elif k == "branch":
            cur["branch"] = v[len("refs/heads/"):] if v.startswith("refs/heads/") else v
        elif k == "detached":
            cur["detached"] = True
        elif k == "bare":
            cur["bare"] = True
    return res


def current_branch(wt):
    """Short branch name, or None when HEAD is detached."""
    try:
        return run(wt, ["symbolic-ref", "--quiet", "--short", "HEAD"]).strip() or None
    except GitError:
        return None


def rev_parse(wt, rev):
    """Full sha of rev (commit or tree); raises GitError if unknown."""
    return run(wt, ["rev-parse", "--verify", "--quiet", rev + "^{object}"]).strip()


def commit_sha(wt, rev):
    """Full sha of the commit rev names; raises GitError if it names none."""
    return run(wt, ["rev-parse", "--verify", "--quiet", rev + "^{commit}"]).strip()


_SHA_RE = re.compile(r"^[0-9a-f]{40}(?:[0-9a-f]{24})?$")
_ANCESTRY = {}


def is_ancestor(wt, a, b):
    """True when commit a is an ancestor of (or is) b. Cached when both are
    full shas: a commit's history never changes."""
    key = (os.path.realpath(wt), a, b)
    if key in _ANCESTRY:
        return _ANCESTRY[key]
    res = ok(wt, ["merge-base", "--is-ancestor", a, b])
    if _SHA_RE.match(a or "") and _SHA_RE.match(b or ""):
        if len(_ANCESTRY) > 4096:
            _ANCESTRY.clear()
        _ANCESTRY[key] = res
    return res


def on_branch(wt, sha, base, head_rev="HEAD"):
    """True when commit sha is in base..head_rev: reachable from head_rev
    and not from base (the merge-base). base None: reachable is enough."""
    if not is_ancestor(wt, sha, head_rev):
        return False
    return base is None or not is_ancestor(wt, sha, base)


def short(sha):
    """The 7-character form of a sha ('' for None)."""
    return str(sha or "")[:7]


def head(wt):
    """Full sha of HEAD, or None in a repo with no commits."""
    try:
        return rev_parse(wt, "HEAD")
    except GitError:
        return None


def exists(wt, rev):
    """True when rev names an object in the repo."""
    return ok(wt, ["cat-file", "-e", rev])


_base_cache = {}  # realpath(wt) -> (monotonic time, ref)
_base_lock = threading.Lock()
_base_here = threading.local()  # .ref: the base this thread's request asked for


def valid_base(ref):
    """ref when it can name a base (no option-like or control characters,
    at most 255 long), else ValueError. Whether it exists is merge_base's
    business (it falls back to the root commit)."""
    if (not isinstance(ref, str) or not ref or len(ref) > 255 or ref.startswith("-")
            or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in ref)):
        raise ValueError(f"bad base {ref!r}"[:120])
    return ref


class using_base:
    """with using_base(ref): base_ref() is ref in this thread (None: no
    override). The server wraps each request in one: the base is the view's."""

    def __init__(self, ref):
        self.ref = valid_base(ref) if ref else None

    def __enter__(self):
        self.prev = getattr(_base_here, "ref", None)
        _base_here.ref = self.ref
        return self

    def __exit__(self, *exc):
        _base_here.ref = self.prev


def base_ref(wt=None):
    """The base branch ref: the thread's using_base, else $DECK_BASE, else the
    base remote's default branch (its HEAD, else <remote>/main,
    <remote>/master), else local main or master, else 'main'. Detection is
    cached per worktree for 5 seconds."""
    here = getattr(_base_here, "ref", None)
    if here:
        return here
    env = os.environ.get("DECK_BASE")
    if env:
        return env
    if wt is None:
        return BASE_BRANCHES[0]
    key = os.path.realpath(wt)
    now = time.monotonic()
    with _base_lock:
        hit = _base_cache.get(key)
        if hit and now - hit[0] < 5:
            return hit[1]
    ref = _detect_base(wt)
    with _base_lock:
        _base_cache[key] = (now, ref)
    return ref


def branch_refs(wt, limit=500):
    """Local and remote-tracking branch names (short), most recently
    committed first; remote HEAD symrefs left out."""
    out = run(wt, ["for-each-ref", "--sort=-committerdate", f"--count={limit}",
                   "--format=%(refname:short)%09%(symref)", "refs/heads", "refs/remotes"])
    names = []
    for ln in out.splitlines():
        name, _, sym = ln.partition("\t")
        if name and not sym:
            names.append(name)
    return names


def base_remote(wt):
    """The remote the default base comes from: origin when there is one,
    else the first `git remote` lists; None without remotes."""
    try:
        remotes = run(wt, ["remote"]).split()
    except GitError:
        return None
    return "origin" if "origin" in remotes else (remotes[0] if remotes else None)


def _detect_base(wt):
    remote = base_remote(wt)
    cands = []
    if remote:
        try:
            head = run(wt, ["symbolic-ref", "-q", "--short", f"refs/remotes/{remote}/HEAD"]).strip()
            if head:
                cands.append(head)
        except GitError:
            pass
        cands += [f"{remote}/{b}" for b in BASE_BRANCHES]
    cands += list(BASE_BRANCHES)
    for c in cands:
        if exists(wt, c + "^{commit}"):
            return c
    return BASE_BRANCHES[0]


def merge_base(wt, base=None, head_rev="HEAD"):
    """Merge-base of base (default base_ref(wt)) and head_rev.

    Falls back to the root commit of head_rev when base is missing or shares
    no history (base_found() tells which). Returns None when there are no
    commits at all.
    """
    return merge_base_found(wt, base, head_rev)[0]


def merge_base_found(wt, base=None, head_rev="HEAD"):
    """(merge_base(...), base_found(...)) with one merge-base call."""
    try:
        return run(wt, ["merge-base", base or base_ref(wt), head_rev]).strip(), True
    except GitError:
        pass
    try:
        roots = run(wt, ["rev-list", "--max-parents=0", head_rev]).split()
    except GitError:
        return None, False
    return (roots[-1] if roots else None), False


def base_found(wt, base=None, head_rev="HEAD"):
    """False when merge_base() fell back to the root commit: base is not a
    known ref, or it shares no history with head_rev."""
    return ok(wt, ["merge-base", base or base_ref(wt), head_rev])


# --- snapshot --------------------------------------------------------------

_SNAP_LOCK = threading.Lock()
_SNAP = {}  # realpath(wt) -> {now, next}: the _Slot running and the one after it


def snapshot(wt):
    """Tree sha of the working tree, untracked files included (.gitignore applies).

    Copies the worktree's index to a temp file and runs `git add -A` and
    `git write-tree` against the copy; the real index is never touched.
    One runs at a time per worktree. A call made meanwhile may be about a
    newer edit, so it doesn't take that answer: all such calls share the
    one that starts next.
    """
    key = os.path.realpath(wt)
    with _SNAP_LOCK:
        run_ = _SNAP.setdefault(key, {"now": None, "next": None})
        before = run_["now"]
        if before is None:
            mine, owner = _Slot(), True
            run_["now"] = mine
        else:
            mine, owner = run_["next"], run_["next"] is None
            if owner:
                mine = run_["next"] = _Slot()
    if not owner:
        return mine.result()
    try:
        if before is not None:
            before.done.wait()  # ends: every Git call in it has a time limit
        mine.tree = _snapshot(wt)
    except BaseException as e:
        mine.error = e
        raise
    finally:
        with _SNAP_LOCK:
            run_["now"], run_["next"] = run_["next"], None
            if run_["now"] is None:
                _SNAP.pop(key, None)
        mine.done.set()
    return mine.tree


class _Slot:
    """One snapshot: its tree or error once done."""

    def __init__(self):
        self.done = threading.Event()
        self.tree = self.error = None

    def result(self):
        self.done.wait()
        if self.error is not None:
            raise self.error
        return self.tree


def _snapshot(wt):
    top = toplevel(wt)
    real = git_path(top, "index")
    tmpdir = tempfile.mkdtemp(prefix="deck-idx-")
    try:
        tmp = os.path.join(tmpdir, "index")
        env = {"GIT_INDEX_FILE": tmp}

        def fresh():
            if os.path.exists(real):
                shutil.copyfile(real, tmp)

        fresh()
        try:
            run(top, ["add", "-A", "--", "."], env=env)
        except GitError as e:
            if e.code == "timeout":
                raise
            # One bad path stops `git add`: a file deleted while it ran (a
            # build, a test), one that can't be read, an empty nested repo.
            fresh()
            _add_readable(top, env)
        return run(top, ["write-tree"], env=env).strip()
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _add_readable(top, env, tries=8):
    """`git add -A` that leaves out the paths Git can't add."""
    for left in reversed(range(tries)):
        out = run(top, ["ls-files", "-z", "-o", "-m", "-d", "--exclude-standard"], env=env, text=False)
        keep = []
        for p in dict.fromkeys(out.split(b"\0")):
            full = os.path.join(os.fsencode(top), p)
            if not p or p.endswith(b"/") and not _has_commit(full):
                continue
            if os.path.lexists(full) and not os.path.islink(full) and not os.access(full, os.R_OK):
                continue
            keep.append(p.rstrip(b"/"))
        try:
            run(top, ["update-index", "--add", "--remove", "-z", "--stdin"], env=env,
                input=b"".join(p + b"\0" for p in keep))
            return
        except GitError as e:
            if e.code == "timeout" or not left:
                raise


def _has_commit(repo):
    return ok(os.fsdecode(repo), ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])


def resolve_rev(wt, rev):
    """Map the pseudo-rev 'worktree' to a snapshot() tree; other revs pass through."""
    return snapshot(wt) if rev == WORKTREE else rev


# --- content ---------------------------------------------------------------

def is_binary(text):
    """git's heuristic: a NUL in the first 8000 bytes (show_file keeps NULs)."""
    return text is not None and "\0" in text[:8000]


def show_file(wt, rev, path):
    """Text of path at rev (commit or tree sha), or None if it isn't there."""
    rev = resolve_rev(wt, rev)
    try:
        return run(wt, ["cat-file", "blob", f"{rev}:{path}"])
    except GitError:
        return None


def line_counts(wt, rev, paths):
    """{path: number of lines} of each path's blob at rev (one `cat-file
    --batch` for all); a path missing at rev, or not nameable on one input
    line, is left out. A last line without a newline counts."""
    rev = resolve_rev(wt, rev)
    names = [p for p in dict.fromkeys(paths) if "\n" not in p and "\r" not in p]
    if not names:
        return {}
    out = run(wt, ["cat-file", "--batch"], text=False,
              input="".join(f"{rev}:{p}\n" for p in names).encode())
    counts, i = {}, 0
    for p in names:
        nl = out.index(b"\n", i)
        head = out[i:nl].split()
        i = nl + 1
        if len(head) != 3:  # "<name> missing"
            continue
        size = int(head[2])
        blob = out[i:i + size]
        i += size + 1
        counts[p] = blob.count(b"\n") + (1 if blob and not blob.endswith(b"\n") else 0)
    return counts


def literal(paths):
    """Pathspecs for exactly these paths: `app/[id]` is a name, not a pattern."""
    return [":(top,literal)" + p for p in paths]


def diff(wt, a, b, paths=None, context=3, extra=()):
    """Unified diff text a..b with rename detection (-M). Either side may be 'worktree'."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    args = ["diff", "--no-color", "--no-ext-diff", "-M", f"-U{int(context)}", *extra, a, b]
    if paths:
        args += ["--", *literal(paths)]
    return run(wt, args)


def name_status(wt, a, b, paths=None):
    """Changed files a..b with -M: [{status: 'A'|'M'|'D'|'R'|..., path, old_path, score}]."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    args = ["diff", "--name-status", "-z", "-M", a, b]
    if paths:
        args += ["--", *literal(paths)]
    toks = run(wt, args).split("\0")
    res, i = [], 0
    while i < len(toks) and toks[i]:
        st = toks[i]
        code = st[0]
        if code in "RC":
            old, new = toks[i + 1], toks[i + 2]
            res.append({"status": code, "path": new, "old_path": old,
                        "score": int(st[1:] or 0)})
            i += 3
        else:
            res.append({"status": code, "path": toks[i + 1], "old_path": None, "score": None})
            i += 2
    return res


def log(wt, base, head_rev="HEAD"):
    """Commits base..head_rev, newest first: [{sha, short, subject, author, date}]."""
    fmt = "%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1e"
    rng = f"{base}..{head_rev}" if base else head_rev
    out = run(wt, ["log", f"--format={fmt}", rng])
    res = []
    for rec in out.split("\x1e"):
        rec = rec.strip("\n")
        if not rec:
            continue
        sha, short, subj, author, date = rec.split("\x1f")
        res.append({"sha": sha, "short": short, "subject": subj, "author": author, "date": date})
    return res


def commits_touching(wt, a, b, path):
    """Commit shas in a..b that touched path, oldest first."""
    out = run(wt, ["rev-list", "--reverse", f"{a}..{b}", "--", *literal([path])])
    return out.split()


_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def hunks(wt, a, b, old_path, new_path=None):
    """Zero-context hunks of one file a..b (histogram): [(old_start, old_len, new_start, new_len)]."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    paths = [old_path] if not new_path or new_path == old_path else [old_path, new_path]
    out = run(wt, ["diff", "--no-color", "--no-ext-diff", "--histogram", "-M", "-U0",
                   a, b, "--", *literal(paths)])
    res = []
    for line in out.split("\n"):
        m = _HUNK.match(line)
        if m:
            res.append((int(m.group(1)), int(m.group(2) if m.group(2) is not None else 1),
                        int(m.group(3)), int(m.group(4) if m.group(4) is not None else 1)))
    return res


def blob_id(wt, rev, path):
    """Blob sha of path in rev (a commit or tree sha), or None."""
    if not rev:
        return None
    try:  # not rev_parse: its ^{object} suffix would read as part of the path
        return run(wt, ["rev-parse", "--verify", "--quiet", f"{rev}:{path}"]).strip() or None
    except GitError:
        return None


def file_differs(wt, rev, path, at_rev=False):
    """True when the working-tree file differs from path at rev (missing
    counts as different). at_rev: show_file(wt, rev, path) when the caller
    has read it already."""
    top = toplevel(wt)
    full = os.path.join(top, path)
    if at_rev is False:
        at_rev = show_file(top, rev, path) if rev else None
    try:
        with open(full, encoding="utf-8", errors="replace", newline="") as f:
            cur = f.read()
    except OSError:
        cur = None
    return cur != at_rev


# --- change identity (viewed history) ----------------------------------------
#
# A "unit" is one file's change in one commit (a merge: its remerge-diff),
# or one file's change between two trees. Its identity is the per-file
# patch-id of its chunk, computed with pinned diff settings so user config
# never changes it. See DESIGN.md, "Viewed follows the change".

# Pinned diff settings for ids, so user config never changes a change's identity.
PID_CFG = ["-c", "diff.algorithm=myers", "-c", "diff.indentHeuristic=true",
           "-c", "diff.interHunkContext=0", "-c", "diff.suppressBlankEmpty=false",
           "-c", "diff.renameLimit=1000",
           "-c", "diff.relative=false", "-c", "diff.submodule=short",
           "-c", "log.showSignature=false", "-c", "log.showRoot=true"]
PID_DIFF = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-relative",
            "--submodule=short", "-M", "-U3", "--src-prefix=a/", "--dst-prefix=b/",
            "-O/dev/null"]  # an empty order file: git's own order, whatever diff.orderFile says
# Id patches only (a shown patch keeps git's abbreviations and the user's
# attributes): full-length `index` lines and conflict labels, since
# abbreviations grow with the repo and binary and remerge ids hash them;
# no user attributes file (pid_env pins the worktree's .gitattributes).
ID_CFG = [*PID_CFG, "-c", "core.abbrev=40", "-c", "core.attributesFile=/dev/null"]
ID_DIFF = [*PID_DIFF, "--full-index"]
BIG_BLOB = 1 << 20     # a unit with an old or new blob over this uses the blob-pair id, everywhere
LOCKFILES = {
    "pnpm-lock.yaml", "package-lock.json", "yarn.lock", "npm-shrinkwrap.json",
    "go.sum", "Cargo.lock", "poetry.lock", "uv.lock", "Pipfile.lock",
    "composer.lock", "Gemfile.lock", "bun.lockb", "flake.lock",
}
# Pathspecs leaving every lockfile out of an id patch (both id producers
# use the same ones, so rename pairing is the same in every view; a shown
# patch leaves them out by literal path, server._lock_excludes, and any
# unit touching a lockfile has a blob-pair id either way).
LOCK_EXCLUDES = [f":(top,exclude,glob)**/{n}" for n in sorted(LOCKFILES)]
STATUS_WORDS = {"A": "added", "M": "modified", "D": "deleted", "R": "renamed",
                "C": "copied", "T": "type-changed", "U": "unmerged"}
_NULL = re.compile(r"^0+$")

_CLOCK = threading.Lock()   # guards the caches below
MAX_UNITS = 200_000
_PATCH_IDS = OrderedDict()  # (base, target) -> [unit]
_UNITS = {}                 # commit sha -> {aid, merge, files}
_REVLIST = {}               # (include, exclude, limit) -> [sha] | None
_EMPTY = {}                 # realpath(wt) -> empty tree sha
_FLAGS = {"stable": False, "remerge": True}


def pid_env(wt):
    """Env for id computations: .gitattributes read from the empty tree, not
    the worktree (git >= 2.40; older git ignores it), so every worktree
    computes the same ids (with ID_CFG's core.attributesFile)."""
    return {"GIT_ATTR_SOURCE": empty_tree(wt)}


def is_lockfile(path):
    return os.path.basename(path) in LOCKFILES


def empty_tree(wt):
    """Sha of the empty tree in wt's object format."""
    key = os.path.realpath(wt)
    t = _EMPTY.get(key)
    if t is None:
        t = _EMPTY[key] = run(wt, ["hash-object", "-t", "tree", "/dev/null"]).strip()
    return t


def aid(email, epoch):
    """The "logical commit" identity: author email and author time, which
    amend, rebase and cherry-pick keep. Collides (split commits, scripted
    history), so it is only ever used together with other evidence."""
    return hashlib.sha1(f"{(email or '').lower()}\0{epoch}".encode()).hexdigest()[:16]


def tree_of(wt, rev):
    """Tree sha of rev (a commit or a tree)."""
    return run(wt, ["rev-parse", "--verify", "--quiet", rev + "^{tree}"]).strip()


def rev_list(wt, include, exclude=(), limit=2000):
    """Commits reachable from include and not from exclude, newest first in
    topo order; None when there are more than limit. Cached when every rev
    is a full sha."""
    inc = [include] if isinstance(include, str) else list(include)
    exc = [exclude] if isinstance(exclude, str) else list(exclude)
    exc = [e for e in exc if e]
    key = (tuple(inc), tuple(exc), limit)
    cache = all(_SHA_RE.match(r or "") for r in inc + exc)
    if cache:
        with _CLOCK:
            if key in _REVLIST:
                return _REVLIST[key]
    out = run(wt, ["rev-list", "--topo-order", f"-n{limit + 1}", *inc, *["^" + e for e in exc], "--"]).split()
    res = None if len(out) > limit else out
    if cache:
        with _CLOCK:
            if len(_REVLIST) > 1024:
                _REVLIST.clear()
            _REVLIST[key] = res
    return res


def graph(wt, base, head_rev="HEAD", limit=1000):
    """(nodes, truncated, hidden): commits base..head_rev (head_rev alone
    when base is falsy), newest first in topo order:
    [{sha, short, parents, subject, body, note, author, date, aid, merge}] (body:
    the message after the subject line, trailing blank lines dropped; ''
    when none). truncated when there are more than limit; hidden is then
    how many are left out."""
    # Each -z record is two NUL-terminated fields: metadata/message, then note.
    fmt = "%H%x1f%h%x1f%P%x1f%an%x1f%aI%x1f%ae%x1f%at%x1f%s%x1f%b%x00%N"
    rng = f"{base}..{head_rev}" if base else head_rev
    legacy.notes(wt)
    out = run(wt, ["log", "-z", "--topo-order", "--no-notes", "--notes=refs/notes/deck",
                   f"-n{limit + 1}", f"--format={fmt}", rng, "--"])
    nodes = []
    fields = iter(out.split("\x00"))
    for rec, note in zip(fields, fields):
        sha, sh, parents, author, date, email, at, subj, body = rec.split("\x1f", 8)
        ps = parents.split()
        nodes.append({"sha": sha, "short": sh, "parents": ps, "subject": subj,
                      "body": body.strip("\n").rstrip(), "note": note.strip("\n"), "author": author, "date": date,
                      "aid": aid(email, at), "merge": len(ps) > 1})
    truncated = len(nodes) > limit
    hidden = 0
    if truncated:
        nodes = nodes[:limit]
        hidden = int(run(wt, ["rev-list", "--count", rng, "--"]).strip()) - limit
    return nodes, truncated, hidden


def refs(wt):
    """{commit sha: [{name, kind}]} of local branches, tags (annotated ones
    peeled) and remote branches; kind is branch, tag or remote."""
    out = run(wt, ["for-each-ref", "--format=%(objectname)%00%(*objectname)%00%(refname)",
                   "refs/heads", "refs/tags", "refs/remotes"])
    res = {}
    for line in out.splitlines():
        parts = line.split("\0")
        if len(parts) != 3:
            continue
        obj, peeled, ref = parts
        for prefix, kind in (("refs/heads/", "branch"), ("refs/tags/", "tag"),
                             ("refs/remotes/", "remote")):
            if ref.startswith(prefix):
                name = ref[len(prefix):]
                break
        else:
            continue
        if kind == "remote" and name.endswith("/HEAD"):
            continue
        res.setdefault(peeled or obj, []).append({"name": name, "kind": kind})
    return res


# -- patches -------------------------------------------------------------------

def _lines(text):
    """text split into lines that keep their "\\n" (only "\\n" ends a line)."""
    parts = text.split("\n")
    out = [p + "\n" for p in parts[:-1]]
    if parts[-1]:
        out.append(parts[-1])
    return out


def split_patch(text):
    """Split a multi-file patch into per-file chunks (in order), one per
    changed file; anything before the first `diff --git` is dropped. A type
    change (file <-> symlink) is printed as two sections, a deletion and an
    addition, under the same `diff --git` header line; they stay together
    as one chunk."""
    chunks, cur = [], []
    for line in _lines(text):
        if line.startswith("diff --git "):
            if cur and line != cur[0]:
                chunks.append("".join(cur))
                cur = []
            cur.append(line)
        elif cur:
            cur.append(line)
    if cur:
        chunks.append("".join(cur))
    return chunks


_ESC = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}


def unquote(s):
    """A path as git prints it: C-quoted ("a/x\\ty") or plain."""
    if len(s) < 2 or not (s.startswith('"') and s.endswith('"')):
        return s
    body, out, i = s[1:-1], bytearray(), 0
    while i < len(body):
        c = body[i]
        if c == "\\" and i + 1 < len(body):
            n = body[i + 1]
            if n in "01234567" and re.match(r"[0-7]{3}", body[i + 1:i + 4]):
                out.append(int(body[i + 1:i + 4], 8))
                i += 4
                continue
            out.append(_ESC.get(n, ord(n)))
            i += 2
            continue
        out += c.encode("utf-8", "surrogateescape")
        i += 1
    return out.decode("utf-8", "replace")


def _header_path(line):
    """The new-side path of a `diff --git a/X b/Y` line."""
    rest = line[len("diff --git "):].rstrip("\n")
    if rest.endswith('"'):
        # an escaped quote inside a quoted name is \", so ' "b/' starts the b side
        j = rest.rfind(' "b/')
        b = unquote(rest[j + 1:]) if j >= 0 else unquote(rest)
    else:
        n = (len(rest) - 5) // 2
        if (len(rest) - 5) % 2 == 0 and rest[:2] == "a/" and rest[2 + n:5 + n] == " b/" \
                and rest[2:2 + n] == rest[5 + n:]:
            b = "b/" + rest[5 + n:]
        else:
            k = rest.find(" b/")
            b = rest[k + 1:] if k >= 0 else rest
    return b[2:] if b.startswith("b/") else b


def chunk_path(chunk):
    """The path a chunk is about, from its header: `+++ b/<p>`, else
    `rename to <p>`, else the `diff --git` line's b/ side."""
    lines = _lines(chunk)
    for ln in lines[1:]:
        if ln.startswith(("@@", "Binary files", "GIT binary patch", "diff --git ")):
            break
        ln = ln.rstrip("\n")
        if ln.startswith("+++ "):
            p = ln[4:]
            if p.endswith("\t"):
                p = p[:-1]
            if p != "/dev/null":
                p = unquote(p)
                return p[2:] if p.startswith("b/") else p
        elif ln.startswith("rename to "):
            return unquote(ln[len("rename to "):])
    return _header_path(lines[0]) if lines else ""


_HUNK_HDR = re.compile(r"^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@")
_CORE_HEAD = ("diff --git ", "old mode ", "new mode ", "new file mode ", "deleted file mode ",
              "rename from ", "rename to ", "copy from ", "copy to ", "--- ", "+++ ")


def core_id(chunk):
    """sha1 over a chunk's file headers (diff --git, modes, renames, ---/+++)
    and its +, - and \\ body lines; index, similarity, @@ and context lines
    are left out, so a rebase that only moved the context keeps it. None
    when the chunk has no +/- line (binary, mode-only, rename-only, empty)."""
    h = hashlib.sha1()
    body = False
    old = new = 0
    for ln in _lines(chunk):
        if old > 0 or new > 0:
            c = ln[:1]
            if c == " ":
                old -= 1
                new -= 1
            elif c == "-":
                old -= 1
                body = True
                h.update(ln.encode("utf-8", "surrogateescape"))
            elif c == "+":
                new -= 1
                body = True
                h.update(ln.encode("utf-8", "surrogateescape"))
            elif c == "\\":
                h.update(ln.encode("utf-8", "surrogateescape"))
            else:  # malformed: back to headers
                old = new = 0
            continue
        m = _HUNK_HDR.match(ln)
        if m:
            old = int(m.group(1)) if m.group(1) is not None else 1
            new = int(m.group(2)) if m.group(2) is not None else 1
        elif ln.startswith("\\"):
            h.update(ln.encode("utf-8", "surrogateescape"))
        elif ln.startswith(_CORE_HEAD):
            h.update(ln.encode("utf-8", "surrogateescape"))
    return h.hexdigest() if body else None


def _raw_entries(toks, i):
    """Parse raw entries from NUL tokens starting at i (a token that does
    not start with ':' ends them). Returns (entries, next i)."""
    res = []
    while i < len(toks):
        t = toks[i].lstrip("\n")
        if not t.startswith(":"):
            break
        f = t[1:].split(" ")
        if len(f) < 5:
            break
        code = f[4][:1]
        if code in "RC":
            old, new = toks[i + 1], toks[i + 2]
            i += 3
        else:
            old = new = toks[i + 1]
            i += 2
        res.append({"status": code, "path": new, "oldPath": old, "oldMode": f[0],
                    "newMode": f[1], "oldBlob": f[2], "newBlob": f[3]})
    return res, i


def _raw_z(text):
    """Entries of `diff -z --raw --no-abbrev`: [{status (letter), path,
    oldPath (== path unless renamed/copied), oldMode, newMode, oldBlob, newBlob}]."""
    return _raw_entries(text.split("\0"), 0)[0]


def diff_raw(wt, base, target):
    """Changed files base..target (-M, pinned settings) as _raw_z entries."""
    return _raw_z(run(wt, [*PID_CFG, "diff", "-z", "--raw", "--no-abbrev", "-M",
                           "--no-relative", "-O/dev/null", base, target, "--"]))


def blob_sizes(wt, shas):
    """{blob sha: size} of the given blobs (one cat-file call; null shas
    and missing objects, e.g. submodule commits, are left out)."""
    want = sorted({s for s in shas if s and not _NULL.match(s)})
    if not want:
        return {}
    out = run(wt, ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
              input="".join(s + "\n" for s in want).encode())
    res = {}
    for line in out.splitlines():
        f = line.split()
        if len(f) == 3 and f[1] == "blob":
            res[f[0]] = int(f[2])
    return res


def _is_big(e, sizes):
    return max(sizes.get(e["oldBlob"], 0), sizes.get(e["newBlob"], 0)) > BIG_BLOB


def _blob_only(e, sizes):
    """Units whose id is the blob-pair id in every producer."""
    return is_lockfile(e["path"]) or is_lockfile(e["oldPath"]) or _is_big(e, sizes)


def _big_excludes(entries, sizes):
    """Pathspecs leaving big units out of an id patch (their old path too,
    when no other entry uses it)."""
    paths = {e["path"] for e in entries}
    out = []
    for e in entries:
        if _is_big(e, sizes):
            out.append(":(top,exclude,literal)" + e["path"])
            if e["oldPath"] != e["path"] and e["oldPath"] not in paths:
                out.append(":(top,exclude,literal)" + e["oldPath"])
    return out


def blob_pair_id(e):
    """The id of a unit identified by its blobs (lockfiles, big blobs, and
    any unit patch-id could not name)."""
    s = "\0".join((e["status"], e["oldPath"], e["path"], e["oldMode"], e["newMode"],
                   e["oldBlob"], e["newBlob"]))
    return "b:" + hashlib.sha1(s.encode("utf-8", "surrogateescape")).hexdigest()


def pair_chunks(entries, chunks):
    """[(entry, chunk | None)]: each chunk paired with its raw entry by the
    path parsed from its header, never by order. A chunk with no entry is
    dropped (remerge header-only chunks); an entry with no chunk gets None."""
    by = {}
    for ch in chunks:
        # a chunk decoded with surrogateescape (id patches) names a
        # non-UTF-8 path as raw entries decode it (replace)
        p = chunk_path(ch).encode("utf-8", "surrogateescape").decode("utf-8", "replace")
        by.setdefault(p, ch)
    return [(e, by.get(e["path"])) for e in entries]


def patch_id_list(wt, chunks):
    """[pid | None] per chunk, from one `git patch-id --verbatim` call (a
    synthetic `commit <n>` line before each chunk makes it one id per file)."""
    if not chunks:
        return []
    data = "".join(f"commit {i:040x}\n{ch}" + ("" if ch.endswith("\n") else "\n")
                   for i, ch in enumerate(chunks)).encode("utf-8", "surrogateescape")
    pids = [None] * len(chunks)
    out = None
    if not _FLAGS["stable"]:
        try:
            out = run(wt, ["patch-id", "--verbatim"], input=data)
        except GitError:
            _FLAGS["stable"] = True  # git < 2.39
    if out is None:
        out = run(wt, ["patch-id", "--stable"], input=data)
    for line in out.splitlines():
        f = line.split()
        if len(f) == 2:
            try:
                idx = int(f[1], 16)
            except ValueError:
                continue
            if 0 <= idx < len(pids):
                pids[idx] = f[0]
    return pids


def _unit(e, pid, core):
    return {"path": e["path"], "oldPath": e["oldPath"],
            "status": STATUS_WORDS.get(e["status"], e["status"]), "pid": pid, "core": core}


def assign_ids(wt, groups, sizes):
    """groups: [[(entry, chunk|None)]] -> [[unit]] with one patch-id call
    over every chunk that gets a patch-id. Blob-only units (lockfiles, big
    blobs) and units with no chunk or no printed id get blob_pair_id."""
    need = []
    for g in groups:
        for e, ch in g:
            if ch is not None and not _blob_only(e, sizes):
                need.append(ch)
    pids = iter(patch_id_list(wt, need))
    res = []
    for g in groups:
        units = []
        for e, ch in g:
            pid = core = None
            if ch is not None and not _blob_only(e, sizes):
                pid = next(pids)
                if pid:
                    core = core_id(ch)
            units.append(_unit(e, pid or blob_pair_id(e), core if pid else None))
        res.append(units)
    return res


def patch_ids(wt, base, target):
    """Per-file ids of base..target (resolved shas; a snapshot is a tree
    sha): [{path, oldPath, status, pid, core}]. Cached (LRU 512)."""
    key = (base, target)
    with _CLOCK:
        if key in _PATCH_IDS:
            _PATCH_IDS.move_to_end(key)
            return [dict(u) for u in _PATCH_IDS[key]]
    entries = diff_raw(wt, base, target)
    units = []
    if entries:
        sizes = blob_sizes(wt, [s for e in entries for s in (e["oldBlob"], e["newBlob"])])
        patch = run(wt, [*ID_CFG, "diff", *ID_DIFF, base, target, "--", ":/",
                         *LOCK_EXCLUDES, *_big_excludes(entries, sizes)],
                    env=pid_env(wt), errors="surrogateescape")
        units = assign_ids(wt, [pair_chunks(entries, split_patch(patch))], sizes)[0]
    with _CLOCK:
        _PATCH_IDS[key] = units
        # By units too: a few huge diffs hold more than hundreds of commits.
        held = sum(map(len, _PATCH_IDS.values()))
        while len(_PATCH_IDS) > 512 or (held > MAX_UNITS and len(_PATCH_IDS) > 1):
            held -= len(_PATCH_IDS.popitem(last=False)[1])
    return [dict(u) for u in units]


_COMMIT_LINE = re.compile(r"^commit ([0-9a-f]{40,64})$", re.M)
_BATCH = 200
_BATCH_BYTES = 32 << 20


def commit_units(wt, shas):
    """{sha: {aid, merge, files: [{path, oldPath, status, pid, core}] | None}}
    for each commit: a non-merge against its parent (a root against the
    empty tree), a merge as its remerge-diff (what was resolved by hand; a
    clean merge has none). files is None (unknown) for an octopus merge,
    and for every merge when git has no remerge-diff (< 2.36). Cached per
    sha; only uncached commits are computed, in batches."""
    shas = list(dict.fromkeys(shas))
    with _CLOCK:
        todo = [s for s in shas if s not in _UNITS]
    for i in range(0, len(todo), _BATCH):
        _units_batch(wt, todo[i:i + _BATCH])
    with _CLOCK:
        return {s: _UNITS[s] for s in shas if s in _UNITS}


def _units_raw(wt, batch, merges):
    fmt = "--format=commit %H%x1f%P%x1f%ae%x1f%at"
    out = run(wt, [*ID_CFG, "log", "--stdin", "--no-walk=unsorted", fmt, "-z", "--raw",
                   "--no-abbrev", "-M", "--no-relative", "-O/dev/null", f"--diff-merges={merges}"],
              input="".join(s + "\n" for s in batch).encode(),
              env=pid_env(wt))  # a remerge reads merge attributes too
    toks = out.split("\0")
    info, i = {}, 0
    while i < len(toks):
        t = toks[i].lstrip("\n")
        if not t.startswith("commit ") and "\ncommit " in t:
            # a warning printed before the commit line ("Skipping
            # remerge-diff for octopus merges")
            t = t[t.rindex("\ncommit ") + 1:]
        if not t.startswith("commit "):
            i += 1  # empty tokens, and anything unexpected
            continue
        f = t[len("commit "):].split("\x1f")
        i += 1
        entries, i = _raw_entries(toks, i)
        if len(f) == 4:
            info[f[0]] = {"parents": f[1].split(), "aid": aid(f[2], f[3]), "entries": entries}
    return info


def _units_batch(wt, batch):
    merges = "remerge" if _FLAGS["remerge"] else "off"
    try:
        info = _units_raw(wt, batch, merges)
    except GitError as e:
        if merges != "remerge" or "diff-merges" not in e.stderr and "remerge" not in e.stderr:
            raise
        _FLAGS["remerge"] = False  # git < 2.36: merges become unknown
        merges = "off"
        info = _units_raw(wt, batch, merges)
    res = {}
    todo = []
    for s in batch:
        c = info.get(s)
        if c is None:  # not printed (not expected): look the commit up on its own
            f = run(wt, ["log", "-1", "--format=%P%x1f%ae%x1f%at", s, "--"]).strip().split("\x1f")
            c = {"parents": f[0].split(), "aid": aid(f[1], f[2]), "entries": []}
        merge = len(c["parents"]) > 1
        unknown = len(c["parents"]) > 2 or (merge and merges != "remerge")
        res[s] = {"aid": c["aid"], "merge": merge, "files": None if unknown else []}
        if not unknown and c["entries"]:
            todo.append((s, c["entries"]))
    sizes = blob_sizes(wt, [b for _, es in todo for e in es for b in (e["oldBlob"], e["newBlob"])])
    # Commits with a big unit get a call each, with those paths excluded;
    # the rest share calls bounded by an estimated patch size.
    groups, cur, cur_bytes = [], [], 0
    for s, es in todo:
        if any(_is_big(e, sizes) for e in es):
            groups.append(([s], _big_excludes(es, sizes)))
            continue
        est = sum(max(sizes.get(e["oldBlob"], 0), sizes.get(e["newBlob"], 0)) for e in es)
        if cur and cur_bytes + est > _BATCH_BYTES:
            groups.append((cur, []))
            cur, cur_bytes = [], 0
        cur.append(s)
        cur_bytes += est
    if cur:
        groups.append((cur, []))
    texts = {}
    for shas, excl in groups:
        out = run(wt, [*ID_CFG, "log", "--stdin", "--no-walk=unsorted", "--format=commit %H",
                       "-p", *ID_DIFF, f"--diff-merges={merges}", "--", ":/",
                       *LOCK_EXCLUDES, *excl],
                  input="".join(s + "\n" for s in shas).encode(),
                  env=pid_env(wt), errors="surrogateescape")
        parts = _COMMIT_LINE.split(out)
        # parts: [preamble, sha1, text1, sha2, text2, ...]; paired by sha:
        # a commit whose every file is excluded is not printed at all.
        for k in range(1, len(parts) - 1, 2):
            texts[parts[k]] = parts[k + 1]
    pairs = [pair_chunks(es, split_patch(texts.get(s, ""))) for s, es in todo]
    for (s, _), units in zip(todo, assign_ids(wt, pairs, sizes)):
        res[s]["files"] = units
    with _CLOCK:
        if len(_UNITS) + len(res) > 50000:
            _UNITS.clear()
        _UNITS.update(res)


def clear_caches():
    """Forget every cached id, unit and rev-list (tests; a changed git)."""
    with _CLOCK:
        _PATCH_IDS.clear()
        _UNITS.clear()
        _REVLIST.clear()
    _ANCESTRY.clear()
