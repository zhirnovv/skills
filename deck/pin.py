"""Pin states: where a thread stands against the branch as it is now (DESIGN.md).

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
    if th.get("scope"):
        return None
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
    if th.get("scope") == "commit":
        target = live["head"]
    try:
        res = anchor.resolve(wt, th, target)
    except (ValueError, KeyError, TypeError, gitx.GitError) as e:
        res = {"state": "outdated", "path": th.get("path"), "lines": None, "error": str(e)}
    if th.get("scope"):
        present = res["state"] == "current"
        why = "Commit left the branch" if th["scope"] == "commit" else "Path no longer present"
        return {"pin": "pinned" if present else "outdated", "path": th.get("path"),
                "lines": None, "repinTo": None, "anchorState": res["state"],
                "fileExists": present, "why": "" if present else why}
    hist = in_history(wt, depends_on(th), live["head"])
    st = res["state"]
    if hist:
        pin = "pinned" if st in ("current", "moved") else "outdated"
    else:
        pin = "lost" if st == "outdated" else "orphan"
    out = {"pin": pin, "path": res.get("path") or th.get("path"), "lines": res.get("lines"),
           "anchorState": st, "repinTo": None}
    like = None
    if pin == "orphan":
        if st in ("current", "moved"):
            out["repinTo"] = res["lines"]
        elif st == "changed" and res.get("lines") and not res.get("binary"):
            text = gitx.show_file(wt, target, out["path"]) or ""
            s, e = res["lines"]
            like = similarity(th.get("snippet") or [], text.splitlines()[s - 1:e])
            if like >= REPIN_RATIO:
                out["repinTo"] = res["lines"]
    # Whether the file is still there (sync and show --now report it).
    out["fileExists"] = bool(res.get("lines")) or gitx.exists(wt, f"{target}:{out['path']}")
    out["why"] = {
        "pinned": "",
        "outdated": _outdated_why(res, out["fileExists"]) if pin == "outdated" else "",
        "orphan": f"commit {gitx.short(depends_on(th))} left the branch, rebased or amended; "
                  + ("the code is still there" if st in ("current", "moved") else
                     f"its code changed ({like:.0%} similar)" if like is not None else "its code changed"),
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
    history), so pin states read then are provisional: repinning and
    clearing wait until it is finished or aborted."""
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
NEEDS = {"discard": ("outdated", "orphan", "lost")}


def why_not(action, th, p):
    """Why action (a NEEDS key) doesn't apply to th in pin state p ('' when it does)."""
    if p in NEEDS[action]:
        return ""
    tid = th.get("id", "thread")
    return f"{tid} is pinned to its code: resolve it instead of clearing it"


def _loc(path, lines, commit, dirty=False):
    rng = f"{lines[0]}-{lines[-1]}" if lines and lines[0] != lines[-1] else str(lines[0]) if lines else "?"
    return f"{path}:{rng} @ {gitx.short(commit) or 'worktree'}" + (" (uncommitted)" if dirty else "")


def repin(st, th, author, lines=None, path=None, body=None, held=None, tree=None, expect=None):
    """Re-capture th's anchor on the live code at lines (default: where it is now).

    tree is the worktree snapshot lines were read against (taken now when
    not given). expect, when given, is the text those lines had there: if
    the capture reads anything else (the file changed since), nothing is
    written. Raises store.StateError when there is nowhere to put it, when
    expect doesn't match, or while pins are held (why_held; pass held=""
    when the caller checked it)."""
    if th.get("scope"):
        raise store.StateError("Only line discussions can be repinned")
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
        anc = anchor.capture(wt, path, [int(lines[0]), int(lines[-1])], side=side,
                             tree=tree if side == "new" else None)
    except ValueError as e:
        raise store.StateError(str(e))
    if expect is not None and not anc.get("binary") and anc["snippet"] != expect:
        raise store.StateError(f"{th['id']} not repinned: {path} changed during the pass; run it again")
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
    return st.apply({"op": "repin", "thread": th["id"], "anchor": anc, "body": text}, author)


def suggest_commit(wt, th, live=None, i=None):
    """A hint for an open new-side thread whose code changed: the first
    commit after the comment that touched its lines (short sha), or
    "worktree" for an uncommitted edit; None otherwise. i is th's info
    (computed when not given). Only a hint for a question: it may be
    someone else's edit, so nothing resolves on it."""
    if th.get("scope") or th.get("status") != "open" or th.get("side", "new") != "new":
        return None
    try:
        live = live or live_targets(wt)
        i = i or info(wt, th, live)
        if i["pin"] != "outdated" and i.get("anchorState") != "changed":
            return None
        return anchor.suggest_resolving_commit(wt, th, worktree_tree=live["new"])
    except (gitx.GitError, KeyError, TypeError, ValueError):
        return None


BUCKETS = ("repinned", "outdated", "orphan", "lost", "failed", "broken")


def _rng(lines):
    if not lines:
        return "?"
    return f"{lines[0]}-{lines[-1]}" if lines[0] != lines[-1] else str(lines[0])


def _text_at(wt, th, live, i):
    """The lines i["repinTo"] of i["path"] in the live tree th's side reads."""
    rev = live["old"] if th.get("side", "new") == "old" else live["new"]
    text = gitx.show_file(wt, rev, i["path"]) if rev else None
    if text is None or gitx.is_binary(text):
        return None
    a, b = i["repinTo"][0], i["repinTo"][-1]
    return anchor._lines(text)[a - 1:b]


def _placeable(i, near):
    """i (an info) is an orphan sync may repin by itself: its code is
    unchanged (anchor current or moved: the same text, whitespace aside),
    or, when near, nearly (REPIN_RATIO)."""
    if i["pin"] != "orphan" or not i["repinTo"]:
        return False
    return near or i["anchorState"] in ("current", "moved")


def sync(st, author="user", *, dry=False, near=False, suggest=True):
    """Re-place every open thread on the live code (`deck sync`).

    Repins the orphans whose code is unchanged (and, when near, nearly
    unchanged: the page's Repin N); a pinned thread, shifted or not, is
    left alone. Lists the rest by what they need: outdated (its code
    changed after the comment), orphan (its commit left the branch and its
    code changed or is not found; repinTo is where it nearly is), lost.
    Never resolves. dry reports what it would repin and writes nothing.

    Returns {wt, key, head, dry, counts, repinned, outdated, orphan, lost,
    failed, broken} (lists by thread id). Raises store.StateError "Nothing
    synced: " (with near, "Nothing repinned: ") + why_held while pins are
    held; a failure on one thread lands in `failed` and the pass goes on."""
    held = why_held(st.wt)
    if held:
        raise store.StateError(f"Nothing {'repinned' if near else 'synced'}: {held}")
    live = live_targets(st.wt)
    head = gitx.short(live["head"]) if live["head"] else None
    rep = {b: [] for b in BUCKETS}
    counts = {"open": 0, "ok": 0}

    def item(th, i):
        return {"id": th["id"], **{k: th[k] for k in ("scope", "start", "commit") if th.get("scope") and k in th},
                "path": i["path"], "lines": i["lines"], "was": _rng(th.get("lines")),
                "anchorState": i["anchorState"], "intent": th.get("intent"),
                "waitingOn": th.get("waitingOn"),
                "title": store.first_line(th)}

    def classify(th, i):
        """Bucket a thread that is not repinned now."""
        p = i["pin"]
        if p == "pinned":
            counts["ok"] += 1
            return
        it = dict(item(th, i), why=i["why"])
        if p == "outdated":
            it["fileExists"] = i["fileExists"]
            if suggest:
                it["suggestedCommit"] = suggest_commit(st.wt, th, live, i)
        elif p == "orphan":
            it["repinTo"] = i["repinTo"]
        rep[p].append(it)

    for th in st.list():
        if th.get("broken"):
            rep["broken"].append({"id": th["id"], "error": th.get("error")})
            continue
        if th.get("status") != "open":
            continue
        counts["open"] += 1
        try:
            i = info(st.wt, th, live)
        except (gitx.GitError, ValueError, KeyError) as e:
            rep["failed"].append({"id": th["id"], "error": str(e)})
            continue
        if not _placeable(i, near):
            classify(th, i)
            continue
        it = dict(item(th, i), **{"from": f"{th['path']}:{_rng(th.get('lines'))}",
                                 "to": f"{i['path']}:{_rng(i['repinTo'])}"})
        if dry:
            rep["repinned"].append(it)
            continue
        try:
            with st.lock():  # reentrant: st.apply takes it again
                cur = st.get(th["id"])
                if not cur or cur.get("broken") or cur.get("status") != "open":
                    counts["open"] -= 1  # resolved (or broken) meanwhile: not ours now
                    continue
                i2 = info(st.wt, cur, live)
                if not _placeable(i2, near):
                    classify(cur, i2)  # another writer repinned it, or the code moved on
                    continue
                # The worktree may have changed since live was taken (an
                # editor save, a rebase starting): repin re-checks why_held,
                # captures against live's snapshot, and refuses to write if
                # the lines no longer hold the text resolved there.
                repin(st, cur, author, lines=i2["repinTo"], path=i2["path"],
                      tree=live["new"], expect=_text_at(st.wt, cur, live, i2))
                # The written anchor holds exactly this text (expect), so
                # the worktree numbering is where it now sits.
                it.update(path=i2["path"], lines=i2["repinTo"], to=f"{i2['path']}:{_rng(i2['repinTo'])}")
                rep["repinned"].append(it)
        except (store.StoreError, gitx.GitError, ValueError) as e:  # StateError is a StoreError
            rep["failed"].append({"id": th["id"], "error": str(e)})
    counts.update({b: len(rep[b]) for b in BUCKETS})
    return {"wt": st.wt, "key": st.key, "head": head, "dry": dry, "counts": counts, **rep}


def auto_repin(st, author="user"):
    """The page's Repin N: repin every open orphan whose code is (nearly)
    unchanged (sync with near). Returns {repinned: [ids], failed: [{id,
    error}]}: a thread whose repin raised is reported, not dropped. Raises
    store.StateError while pins are held (why_held)."""
    rep = sync(st, author, near=True, suggest=False)
    return {"repinned": [x["id"] for x in rep["repinned"]], "failed": rep["failed"]}
