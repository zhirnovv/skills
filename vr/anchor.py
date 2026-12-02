"""Anchors: capture a line range and find it again in later code (DESIGN §3.5).

An anchor is a dict with: path, side ('new'|'old'), lines [start, end]
(1-based, inclusive), commit (HEAD at capture), dirty, snippet, before,
after, and src (the exact rev the snippet was read from: HEAD's commit when
clean, the snapshot() tree when dirty, the merge-base for old-side anchors).
dirty describes the range, not the file: lines that no uncommitted change
touches are clean, captured from HEAD in HEAD's numbering (an edit above
them shifts the number; resolve maps it back to the worktree).

resolve(wt, anchor, target) -> {state, path, side, lines, target, binary?}
  state: 'current' | 'moved' | 'changed' | 'outdated'; lines is None when
  outdated. A binary file has no lines: capture anchors a thread on one
  to the whole file (lines [1, 1], binary: true, no snippet or context),
  and resolve gives [1, 1] with binary: true, 'current' when the blob is
  unchanged, else 'changed'.
"""
import json
from collections import Counter

from . import gitx

CONTEXT = 3
STATES = ("current", "moved", "changed", "outdated")
STATS = Counter()  # how resolved anchors land, by state
_CACHE = {}
_CACHE_MAX = 4096


def _lines(text):
    return [] if text is None else text.splitlines()


def _norm_ws(s):
    return " ".join(s.split())


def _eq(a, b):
    """Lists equal after rstrip, or after whitespace normalization."""
    if len(a) != len(b):
        return False
    if [x.rstrip() for x in a] == [y.rstrip() for y in b]:
        return True
    return [_norm_ws(x) for x in a] == [_norm_ws(y) for y in b]


# --- capture ---------------------------------------------------------------

def capture(wt, path, lines, side="new", *, tree=None, base=None):
    """Build the anchor fields for path:lines from the current code.

    New side reads the working tree: HEAD's blob when no uncommitted change
    touches the lines, else the snapshot tree (pass `tree` to reuse one). Old side reads the
    merge-base blob (`base` overrides the merge-base sha).
    """
    start, end = int(lines[0]), int(lines[-1])
    if start < 1 or end < start:
        raise ValueError(f"bad line range {lines!r}")
    head = gitx.head(wt)
    text = False  # not read yet
    if side == "old":
        src = base or gitx.merge_base(wt)
        dirty = False
    elif side == "new":
        at_head = gitx.show_file(wt, head, path) if head else None  # read once
        dirty = head is None or gitx.file_differs(wt, head, path, at_rev=at_head)
        if dirty and head is not None:
            tree = tree or gitx.snapshot(wt)
            rng = _committed_range(wt, tree, head, path, start, end, at_head)
            if rng:  # an edit elsewhere in the file: these lines are HEAD's
                (start, end), dirty = rng, False
        src = (tree or gitx.snapshot(wt)) if dirty else head
        if not dirty:
            text = at_head
    else:
        raise ValueError(f"bad side {side!r}")
    if text is False:
        text = gitx.show_file(wt, src, path) if src else None
    if text is None:
        raise ValueError(f"{path} not found at {src or 'HEAD'}")
    if gitx.is_binary(text):
        return {"path": path, "side": side, "lines": [1, 1], "commit": head, "dirty": dirty,
                "src": src, "binary": True, "snippet": [], "before": [], "after": []}
    t = _lines(text)
    if end > len(t):
        raise ValueError(f"{path} has {len(t)} lines; range {start}-{end} is past the end")
    return {
        "path": path,
        "side": side,
        "lines": [start, end],
        "commit": head,
        "dirty": dirty,
        "src": src,
        "snippet": t[start - 1:end],
        "before": t[max(0, start - 1 - CONTEXT):start - 1],
        "after": t[end:end + CONTEXT],
    }


def _committed_range(wt, tree, head, path, start, end, at_head):
    """The range in HEAD's numbering when no uncommitted change touches
    worktree lines start..end of path (tree is the worktree snapshot,
    at_head the file's text at HEAD); None when one does, or the file is
    not a text file at HEAD."""
    if at_head is None or gitx.is_binary(at_head):
        return None
    return _shift(gitx.hunks(wt, tree, head, path), start, end)


# --- resolve ---------------------------------------------------------------

def _src(wt, anchor):
    s = anchor.get("src")
    if s and gitx.exists(wt, s):
        return s
    return anchor.get("commit")


def _key(wt, anchor, target):
    a = {k: anchor.get(k) for k in ("path", "side", "lines", "src", "commit",
                                     "snippet", "before", "after")}
    return (gitx.git_common_dir(wt), json.dumps(a, sort_keys=True), target)


def resolve(wt, anchor, target):
    """Locate anchor in target (a commit or tree sha; 'worktree' snapshots).

    Steps: 0 rename, 1/2 hunk shift checked against the snippet (falls back
    to same place), 3 edited in place via before/after context, 4 outdated.
    Cached in memory by (anchor, target).
    """
    target = gitx.resolve_rev(wt, target)
    key = _key(wt, anchor, target)
    if key in _CACHE:
        return dict(_CACHE[key])
    res = _resolve(wt, anchor, target)
    res["target"] = target
    if len(_CACHE) >= _CACHE_MAX:
        _CACHE.clear()
    _CACHE[key] = dict(res)
    STATS[res["state"]] += 1
    return res


def clear_cache():
    _CACHE.clear()


def _out(state, path, side, lines):
    return {"state": state, "path": path, "side": side,
            "lines": list(lines) if lines else None}


def _resolve_binary(wt, src, target, path, new_path, side):
    same = bool(src) and gitx.blob_id(wt, src, path) == gitx.blob_id(wt, target, new_path)
    res = _out("current" if same else "changed", new_path, side, (1, 1))
    res["binary"] = True
    return res


def _shift(hs, start, end):
    """Map [start, end] through zero-context hunks. Returns (start, end) or None if a hunk overlaps."""
    off = 0
    for a, b, c, d in hs:
        if b == 0:  # pure insertion after old line a
            if a < start:
                off += d
            elif a < end:
                return None
            continue
        lo, hi = a, a + b - 1
        if hi < start:
            off += d - b
        elif lo > end:
            continue
        else:
            return None
    return start + off, end + off


def _offset_before(hs, start):
    """Line offset from hunks lying wholly above `start` (ignores overlapping ones)."""
    off = 0
    for a, b, c, d in hs:
        if b == 0:
            if a < start:
                off += d
        elif a + b - 1 < start:
            off += d - b
    return off


def _find(t, block, lo=0, hi=None):
    """Indices i in [lo, hi] where t[i:i+len(block)] matches block."""
    n = len(block)
    hi = len(t) - n if hi is None else min(hi, len(t) - n)
    return [i for i in range(max(lo, 0), hi + 1) if _eq(t[i:i + n], block)]


def _resolve(wt, anchor, target):
    side = anchor.get("side", "new")
    path = anchor["path"]
    start, end = anchor["lines"][0], anchor["lines"][-1]
    snippet = anchor.get("snippet") or []
    src = _src(wt, anchor)

    # Step 0: rename.
    new_path = path
    t_text = gitx.show_file(wt, target, path)
    if t_text is None:
        if not src:
            return _out("outdated", path, side, None)
        renamed = [r for r in gitx.name_status(wt, src, target)
                   if r["status"] == "R" and r["old_path"] == path]
        if not renamed:
            return _out("outdated", path, side, None)
        new_path = renamed[0]["path"]
        t_text = gitx.show_file(wt, target, new_path)
        if t_text is None:
            return _out("outdated", path, side, None)
    if gitx.is_binary(t_text):
        return _resolve_binary(wt, src, target, path, new_path, side)
    t = _lines(t_text)

    # Step 2 (runs first so duplicate blocks don't fool step 1): hunk shift.
    predicted = start
    same = (start, end)
    if src:
        hs = gitx.hunks(wt, src, target, path, new_path) if src != target else []
        shifted = _shift(hs, start, end)
        if shifted:
            s, e = shifted
            predicted = s
            if _eq(t[s - 1:e], snippet):
                return _out("current" if s == start else "moved", new_path, side, (s, e))
        else:
            # A hunk touches the range: still apply the offset of the hunks above
            # it, so steps 1 and 3 look where the block is now, not at the old
            # line number (which may hold an identical, untouched duplicate).
            off = _offset_before(hs, start)
            predicted = start + off
            same = (start + off, end + off)

    # Step 1: same place (after shifting by the hunks above).
    s, e = same
    if _eq(t[s - 1:e], snippet):
        return _out("current" if s == start else "moved", new_path, side, (s, e))

    # Step 3: edited in place, between the before and after context.
    gap = _between(t, anchor.get("before") or [], anchor.get("after") or [],
                   max(1, len(snippet)), start, predicted)
    if gap:
        return _out("changed", new_path, side, gap)

    # Step 4.
    return _out("outdated", new_path, side, None)


def _between(t, before, after, n, orig_start, predicted):
    """1-based range of the gap between before and after context, or None."""
    max_gap = 3 * n
    if before:
        starts = [i + len(before) for i in _find(t, before)]
    else:
        starts = [0] if orig_start == 1 else []
    cands = []
    for g0 in starts:
        if after:
            for j in _find(t, after, g0 + 1, g0 + max_gap):
                cands.append((g0, j))
        else:
            j = len(t)
            if 1 <= j - g0 <= max_gap:
                cands.append((g0, j))
    if not cands:
        return None
    g0, j = min(cands, key=lambda c: (abs(c[0] + 1 - predicted), c[0]))
    return g0 + 1, j


# --- resolving commit --------------------------------------------------------

def suggest_resolving_commit(wt, anchor, head="HEAD", worktree_tree=None, include_worktree=True):
    """First commit after the anchor's source that touched its range: short sha,
    'worktree' if only the uncommitted change touched it, or None.

    The walk follows head's first parents from the anchor's commit, so it
    only names commits made on top of the code the thread was written on.
    When that commit is no longer in head's history (an amend or a rebase
    rewrote it) there is no such line of commits, and the answer is None:
    walking <old commit>..head would start at whatever the rebase moved
    under the branch (the base branch's own commits) and blame the first
    one that lacks the file."""
    src = _src(wt, anchor)
    if not src:
        return None
    path = anchor["path"]
    start, end = anchor["lines"][0], anchor["lines"][-1]
    base_commit = anchor.get("commit") or src
    if not gitx.is_ancestor(wt, base_commit, head):
        return None
    chain = [(c, c) for c in gitx.run(
        wt, ["rev-list", "--reverse", "--first-parent", f"{base_commit}..{head}"]).split()]
    if include_worktree:
        tree = worktree_tree or gitx.snapshot(wt)
        chain.append((tree, gitx.WORKTREE))
    prev = src
    for rev, label in chain:
        if gitx.show_file(wt, rev, path) is None:
            moved = [r for r in gitx.name_status(wt, prev, rev)
                     if r["status"] == "R" and r["old_path"] == path]
            if not moved:
                return _label(wt, label)  # file deleted: that change touched it
            new_path = moved[0]["path"]
        else:
            new_path = path
        hs = gitx.hunks(wt, prev, rev, path, new_path) if prev != rev else []
        shifted = _shift(hs, start, end)
        if shifted is None:
            return _label(wt, label)
        start, end = shifted
        path, prev = new_path, rev
    return None


def _label(wt, label):
    if label == gitx.WORKTREE:
        return label
    return gitx.run(wt, ["rev-parse", "--short", label]).strip()
