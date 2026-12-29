"""Why each commit exists: Git notes under refs/notes/deck, one short reason
per commit. The commits themselves never change."""
from deck import gitx, legacy, store

LONGEST = 240


def _git(wt, args, **kw):
    try:
        return gitx.run(wt, ["notes", "--ref=" + legacy.NOTES, *args], **kw)
    except gitx.GitError:
        if args[0] == "show":
            raise
        # Git may not know who the user is.
        who = {f"GIT_{role}_{key}": value for role in ("AUTHOR", "COMMITTER")
               for key, value in (("NAME", "Deck"), ("EMAIL", "deck@localhost"))}
        return gitx.run(wt, ["notes", "--ref=" + legacy.NOTES, *args], env=who, **kw)


def commits(wt, rev="HEAD"):
    """The branch's own commits up to rev, oldest first: [{sha, short, subject, reason, date}]."""
    if not gitx.ok(wt, ["rev-parse", "--verify", "-q", rev + "^{commit}"]):
        return []
    nodes = gitx.graph(wt, gitx.merge_base(wt, head_rev=rev), rev)[0]
    return [{"sha": n["sha"], "short": n["short"], "subject": n["subject"], "reason": n["note"], "date": n["date"]}
            for n in reversed(nodes) if not n["merge"]]


def get(wt, sha):
    legacy.notes(wt)
    try:
        return _git(wt, ["show", sha]).strip()
    except gitx.GitError:
        return ""


def put(wt, sha, text, replace=False):
    """Set a commit's reason. One that exists stays unless replace."""
    text = text.strip()
    if not text:
        raise store.StoreError("The reason is empty")
    if len(text) > LONGEST:
        raise store.StoreError(f"The reason has {len(text)} characters. Cut it to {LONGEST}: why, not what")
    old = get(wt, sha)
    if old and old != text and not replace:
        raise store.StoreError(f"This commit already has a reason:\n  {old}\nAdd --replace to rewrite it")
    if old != text:
        _git(wt, ["add", "-f", "-F", "-", sha], input=(text + "\n").encode())
    return old


def drop(wt, sha):
    old = get(wt, sha)
    if old:
        _git(wt, ["remove", sha])
    return old


def _changes(wt, shas):
    """{patch id: sha}: commits that make the same change share one."""
    if not shas:
        return {}
    patch = gitx.run(wt, ["log", "--no-walk", "-p", "--no-color", "--no-ext-diff", "--no-notes", "--format=commit %H", *shas, "--"], errors="surrogateescape")
    return {pid: sha for pid, sha in (line.split() for line in gitx.run(wt, ["patch-id", "--stable"], input=patch.encode("utf-8", "surrogateescape")).splitlines())}


def carry(wt, rev):
    """After commits were rewritten: bring the reasons of rev, the branch as
    it was, to the commits here that make the same change. Returns
    {carried, left}: left are reasons whose commit was squashed or edited."""
    old, new = commits(wt, rev), commits(wt)
    here = {c["sha"]: c for c in new}
    moved = [c for c in old if c["reason"] and c["sha"] not in here]
    was = {sha: pid for pid, sha in _changes(wt, [c["sha"] for c in moved]).items()}
    now = _changes(wt, list(here))
    carried, left = [], []
    for c in moved:
        to = here.get(now.get(was.get(c["sha"])))
        if to and to["reason"] in ("", c["reason"]):
            if not to["reason"]:
                _git(wt, ["add", "-F", "-", to["sha"]], input=(c["reason"] + "\n").encode())
                to["reason"] = c["reason"]
            carried.append({**c, "to": to["short"]})
        else:
            left.append(c)
    return {"carried": carried, "left": left}
