"""Pin states: where a thread stands against the branch as it is now (DESIGN §3.5).

A thread stores path, lines and the commit it was written on. Against the
branch's live code (the worktree for new-side threads, the merge-base for
old-side ones) it is:

  pinned    its commit is in HEAD's history and its lines are unchanged
            (they may have shifted)
  outdated  its commit is in history, but a later change touched its lines
  orphan    its commit is gone from history (rebase, amend), but its code is
            still found
  lost      its commit is gone and its code is not found

"Its commit" is the one its code was read from (depends_on): the commit for
a clean new-side anchor; the merge-base (src) for an old-side one, which a
rewrite of the branch leaves alone; none for a dirty or untracked anchor,
whose code was in the worktree and never in a commit, so only its code
decides (pinned or outdated).

An orphan whose code is unchanged, or nearly (REPIN_RATIO), can be repinned
with no one deciding: `repin_to` gives the lines. Repinning re-captures the
anchor on HEAD, so the thread is pinned again.
"""
import difflib

from . import anchor, gitx, store

PINS = ("pinned", "outdated", "orphan", "lost")
REPIN_RATIO = 0.8


def in_history(wt, commit, head):
    """True when commit is an ancestor of head (or there is no commit to check)."""
    return not commit or not head or gitx.is_ancestor(wt, commit, head)


def depends_on(th):
    """The commit th's code was read from, which must stay in HEAD's
    history; None when no commit holds it (a dirty or untracked anchor)."""
    if th.get("side", "new") == "old":
        return th.get("src") or th.get("commit")
    return None if th.get("dirty") else th.get("commit")


def live_targets(wt, snapshot=None):
    """{side: rev} the live code is read from: worktree snapshot, merge-base."""
    head = gitx.head(wt)
    return {"new": snapshot or gitx.snapshot(wt), "old": gitx.merge_base(wt) or head, "head": head}


def similarity(a, b):
    """0..1 likeness of two line lists, whitespace-insensitive."""
    x = "\n".join(" ".join(s.split()) for s in a)
    y = "\n".join(" ".join(s.split()) for s in b)
    if x == y:
        return 1.0
    return difflib.SequenceMatcher(None, x, y, autojunk=False).ratio()


def info(wt, th, live=None):
    """{pin, lines, path, repinTo, why} for a thread against the live code."""
    live = live or live_targets(wt)
    side = th.get("side", "new")
    target = live["old"] if side == "old" else live["new"]
    try:
        res = anchor.resolve(wt, th, target)
    except (ValueError, KeyError, TypeError, gitx.GitError) as e:
        res = {"state": "outdated", "path": th.get("path"), "lines": None, "error": str(e)}
    hist = in_history(wt, depends_on(th), live["head"])
    st = res["state"]
    if hist:
        pin = "pinned" if st in ("current", "moved") else "outdated"
    else:
        pin = "lost" if st == "outdated" else "orphan"
    out = {"pin": pin, "path": res.get("path") or th.get("path"), "lines": res.get("lines"),
           "anchorState": st, "repinTo": None}
    if pin == "orphan":
        if st in ("current", "moved"):
            out["repinTo"] = res["lines"]
        elif st == "changed" and res.get("lines") and not res.get("binary"):
            text = gitx.show_file(wt, target, out["path"]) or ""
            s, e = res["lines"]
            if similarity(th.get("snippet") or [], text.splitlines()[s - 1:e]) >= REPIN_RATIO:
                out["repinTo"] = res["lines"]
    # Whether the file is still there (runner.why_not_ask refuses Fix on a gone one).
    out["fileExists"] = bool(res.get("lines")) or gitx.exists(wt, f"{target}:{out['path']}")
    out["why"] = {
        "pinned": "",
        "outdated": _outdated_why(res, out["fileExists"]) if pin == "outdated" else "",
        "orphan": f"commit {gitx.short(depends_on(th))} left the branch, rebased or amended; the code is still there",
        "lost": f"commit {gitx.short(depends_on(th))} left the branch and the code is not found",
    }[pin]
    return out


def _outdated_why(res, file_exists):
    if res.get("lines"):
        return "the file changed after the comment" if res.get("binary") else "its lines changed after the comment"
    if not file_exists:
        return "its file was deleted after the comment"
    return "its lines were removed or rewritten after the comment; the file is still there"


def why_held(wt):
    """Why pins can't be acted on now ('' when they can). A rebase, merge
    or other operation stopped half way leaves HEAD and the worktree in a
    state the branch won't keep (a rebase detaches HEAD on a partial
    history), so pin states read then are provisional: repinning,
    clearing, triage and verify wait until it is finished or aborted."""
    rs = gitx.repo_state(wt)
    if not rs:
        return ""
    if rs["op"] == "conflict":
        return "files are unmerged, so pin states are provisional until they are resolved"
    return f"a {rs['op']} is in progress, so pin states are provisional until it is finished or aborted"


def why_not_discard(wt, th, held=None, p=None):
    """Why th can't be cleared (resolved as discarded) now, '' when it can.
    held (why_held) and p (its pin state) are computed when not given."""
    if not th or th.get("broken") or th.get("status") != "open":
        return ""  # store.apply says what is wrong with those
    held = why_held(wt) if held is None else held
    if held:
        return f"Not cleared: {held}"
    return why_not("discard", th, p or pin_of(wt, th))


def pin_of(wt, th, live=None):
    """th's pin state alone; a git failure reads as lost (as the server's thread view does)."""
    try:
        return info(wt, th, live)["pin"]
    except gitx.GitError:
        return "lost"


# The pin states an action applies to (server.why_not, the thread's `can`).
NEEDS = {
    "verify": ("outdated",),            # its code changed: does it address the comment?
    "triage": ("orphan", "lost"),       # its commit is gone: where does it belong now?
    "discard": ("outdated", "orphan", "lost"),
}


def why_not(action, th, p):
    """Why action (a NEEDS key) doesn't apply to th in pin state p ('' when it does)."""
    if p in NEEDS[action]:
        return ""
    tid = th.get("id", "thread")
    return {
        "verify": f"{tid} is {p}: verify is for outdated threads (code changed after the comment)",
        "triage": f"{tid} is {p}: triage is for orphan and lost threads",
        "discard": f"{tid} is pinned to its code: resolve it instead of clearing it",
    }[action]


def _loc(path, lines, commit, dirty=False):
    rng = f"{lines[0]}-{lines[-1]}" if lines and lines[0] != lines[-1] else str(lines[0]) if lines else "?"
    return f"{path}:{rng} @ {gitx.short(commit) or 'worktree'}" + (" (uncommitted)" if dirty else "")


def repin(st, th, author, lines=None, path=None, body=None, run=None, held=None):
    """Re-capture th's anchor on the live code at lines (default: where it is now).

    Raises store.StateError when there is nowhere to put it, or while pins
    are held (why_held; pass held="" when the caller checked it)."""
    wt = st.wt
    held = why_held(wt) if held is None else held
    if held:
        raise store.StateError(f"{th['id']} not repinned: {held}")
    side = th.get("side", "new")
    if lines is None:
        i = info(wt, th)
        lines = i["lines"]
        path = path or i["path"]
        if not lines:
            raise store.StateError(f"{th['id']}: its code is not found; give the lines to pin it to")
    path = path or th.get("path")
    try:
        anc = anchor.capture(wt, path, [int(lines[0]), int(lines[-1])], side=side)
    except ValueError as e:
        raise store.StateError(str(e))
    old = _loc(th.get("path"), th.get("lines"), th.get("commit"), th.get("dirty"))
    new = _loc(path, anc["lines"], anc.get("commit"), anc.get("dirty"))
    if old == new:
        # In place (same lines, same commit): the code under it changed.
        note = f"Repinned to the code now at {new}"
    elif all(anc.get(k) == th.get(k) for k in ("path", "lines", "dirty", "snippet")):
        # The same code on the same lines, only a new commit under it (an
        # amend or rebase rewrote the old one): nothing a reader needs, so
        # the repin event carries no text.
        note = ""
    else:
        note = f"Repinned: {old} → {new}"
    text = "\n\n".join(x for x in ((body or "").strip(), note) if x)
    return st.apply({"op": "repin", "thread": th["id"], "anchor": anc, "body": text, "run": run}, author)


def auto_repin(st, author="user"):
    """Repin every open orphan whose code is (nearly) unchanged. Returns
    the ids. Raises store.StateError while pins are held (why_held)."""
    held = why_held(st.wt)
    if held:
        raise store.StateError(f"Nothing repinned: {held}")
    live = live_targets(st.wt)
    done = []
    for th in st.list():
        if th.get("broken") or th.get("status") != "open":
            continue
        i = info(st.wt, th, live)
        if i["pin"] == "orphan" and i["repinTo"]:
            repin(st, th, author, lines=i["repinTo"], path=i["path"], held="")
            done.append(th["id"])
    return done
