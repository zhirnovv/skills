"""Small git helpers for vr. Standard library only.

Every call runs `git` with GIT_OPTIONAL_LOCKS=0 so read-only commands never
refresh (rewrite) the real index. Nothing here changes a worktree's index,
HEAD or refs; snapshot() works on a temp copy of the index.
"""
import os
import re
import shutil
import subprocess
import tempfile

DEFAULT_BASE = "ed/develop"
WORKTREE = "worktree"  # pseudo-rev: the snapshot() tree of the working tree

_BASE_ENV = {
    "GIT_OPTIONAL_LOCKS": "0",
    "GIT_TERMINAL_PROMPT": "0",
    "LC_ALL": "C",
}
# Keep user config from changing output we parse.
_CFG = ["-c", "core.quotepath=false", "-c", "color.ui=false",
        "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false",
        "-c", "diff.external=", "-c", "core.fsmonitor=false"]


class GitError(Exception):
    def __init__(self, args, code, stderr):
        super().__init__(f"git {' '.join(args)} failed ({code}): {stderr.strip()}")
        self.args_ = args
        self.code = code
        self.stderr = stderr


def run(wt, args, *, env=None, input=None, check=True, text=True):
    """Run `git args` in wt; return stdout (str, or bytes when text=False)."""
    e = dict(os.environ)
    e.update(_BASE_ENV)
    if env:
        e.update(env)
    p = subprocess.run(["git", *_CFG, *args], cwd=wt, env=e, input=input,
                       capture_output=True, text=False)
    if check and p.returncode != 0:
        raise GitError(args, p.returncode, p.stderr.decode("utf-8", "replace"))
    out = p.stdout
    return out.decode("utf-8", "replace") if text else out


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


def git_common_dir(wt):
    """Absolute git common dir (shared by all worktrees of a repo)."""
    d = run(wt, ["rev-parse", "--git-common-dir"]).strip()
    return os.path.abspath(os.path.join(wt, d))


def git_path(wt, name):
    """Absolute path of a per-worktree git file (e.g. 'index', 'HEAD')."""
    p = run(wt, ["rev-parse", "--git-path", name]).strip()
    return os.path.abspath(os.path.join(wt, p))


# Files git leaves in a worktree's git dir while an operation is stopped
# half way, in the order repo_state checks them.
_PAUSED = (("rebase-merge", "rebase"), ("rebase-apply/rebasing", "rebase"),
           ("rebase-apply/applying", "am"), ("MERGE_HEAD", "merge"),
           ("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert"))


def repo_state(wt):
    """The operation stopped half way in wt, or None:
    {op: 'rebase'|'am'|'merge'|'cherry-pick'|'revert'|'conflict', branch,
    unmerged: [paths]}. branch is the branch a rebase is rewriting (HEAD
    is detached meanwhile), else None; 'conflict' is unmerged index
    entries with no operation file (e.g. a conflicted `git stash pop`)."""
    gd = run(wt, ["rev-parse", "--absolute-git-dir"]).strip()
    op = next((word for name, word in _PAUSED if os.path.exists(os.path.join(gd, name))), None)
    toks = run(wt, ["ls-files", "-u", "-z"]).split("\0")
    unmerged = sorted({t.split("\t", 1)[1] for t in toks if "\t" in t})
    if not op and not unmerged:
        return None
    branch = None
    for name in ("rebase-merge/head-name", "rebase-apply/head-name"):
        try:
            with open(os.path.join(gd, name), encoding="utf-8") as f:
                ref = f.read().strip()
        except OSError:
            continue
        branch = ref[len("refs/heads/"):] if ref.startswith("refs/heads/") else None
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


def base_ref():
    """The base branch ref: $VR_BASE or 'ed/develop'."""
    return os.environ.get("VR_BASE") or DEFAULT_BASE


def merge_base(wt, base=None, head_rev="HEAD"):
    """Merge-base of base (default base_ref()) and head_rev.

    Falls back to the root commit of head_rev when base is missing or shares
    no history (base_found() tells which). Returns None when there are no
    commits at all.
    """
    return merge_base_found(wt, base, head_rev)[0]


def merge_base_found(wt, base=None, head_rev="HEAD"):
    """(merge_base(...), base_found(...)) with one merge-base call."""
    try:
        return run(wt, ["merge-base", base or base_ref(), head_rev]).strip(), True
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
    return ok(wt, ["merge-base", base or base_ref(), head_rev])


# --- snapshot --------------------------------------------------------------

def snapshot(wt):
    """Tree sha of the working tree, untracked files included (.gitignore applies).

    Copies the worktree's index to a temp file and runs `git add -A` and
    `git write-tree` against the copy; the real index is never touched.
    """
    top = toplevel(wt)
    real = git_path(top, "index")
    tmpdir = tempfile.mkdtemp(prefix="vr-idx-")
    try:
        tmp = os.path.join(tmpdir, "index")
        if os.path.exists(real):
            shutil.copyfile(real, tmp)
        env = {"GIT_INDEX_FILE": tmp}
        run(top, ["add", "-A", "--", "."], env=env)
        return run(top, ["write-tree"], env=env).strip()
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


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


def diff(wt, a, b, paths=None, context=3, extra=()):
    """Unified diff text a..b with rename detection (-M). Either side may be 'worktree'."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    args = ["diff", "--no-color", "--no-ext-diff", "-M", f"-U{int(context)}", *extra, a, b]
    if paths:
        args += ["--", *paths]
    return run(wt, args)


def name_status(wt, a, b, paths=None):
    """Changed files a..b with -M: [{status: 'A'|'M'|'D'|'R'|..., path, old_path, score}]."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    args = ["diff", "--name-status", "-z", "-M", a, b]
    if paths:
        args += ["--", *paths]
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
    out = run(wt, ["rev-list", "--reverse", f"{a}..{b}", "--", path])
    return out.split()


_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")


def hunks(wt, a, b, old_path, new_path=None):
    """Zero-context hunks of one file a..b (histogram): [(old_start, old_len, new_start, new_len)]."""
    a, b = resolve_rev(wt, a), resolve_rev(wt, b)
    paths = [old_path] if not new_path or new_path == old_path else [old_path, new_path]
    out = run(wt, ["diff", "--no-color", "--no-ext-diff", "--histogram", "-M", "-U0",
                   a, b, "--", *paths])
    res = []
    for line in out.splitlines():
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
