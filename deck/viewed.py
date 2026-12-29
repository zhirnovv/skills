"""deck viewed history: which changes the reviewer has read. Stdlib only.

A unit is one file's change in one commit (or one file's uncommitted
change), identified by the key (path, pid), pid being the per-file
patch-id (gitx.patch_ids / gitx.commit_units). The history is an
append-only log of mark/unmark events on keys, shared by every worktree of
a repo:

    <git-common-dir>/deck/viewed.jsonl              the log
    <archive>/_repos/<name>-<hash8>/viewed.jsonl  a best-effort mirror

Writers serialise on the flock of <git-common-dir>/deck.lock (store.flock);
readers never lock (complete lines only). The log is folded into a Fold
(last event per key) cached per log path and read incrementally.

Public: log_path, mirror_path, Rec, Fold, load, load_at, rev_at, append,
compact, compact_at, restore_at, branch, view_units, review_files,
graph_payload. The rules are in DESIGN.md.
"""
import collections
import hashlib
import json
import os
import re
import sys
import threading
import time

from deck import gitx, legacy, store

PID_RE = re.compile(r"^(?:b:)?[0-9a-f]{40,64}$")
MAX_BYTES = 16 << 20   # compact the log (and its mirror) past this
TAIL = 1000            # events Fold.since can replay
MODES = ("worktree", "head", "commits")  # validates new POSTs only; old log entries still read


# --- files -------------------------------------------------------------------

def log_path(common):
    return os.path.join(legacy.data_dir(common), "viewed.jsonl")


def lock_path(common):
    return legacy.lock_path(common)


def mirror_path(common):
    """The archive mirror of common's log: <archive>/_repos/<name>-<hash8>/viewed.jsonl,
    name being the main worktree's directory name."""
    real = os.path.realpath(common)
    if os.path.basename(real) == ".git":
        name = os.path.basename(os.path.dirname(real))
    else:
        name = os.path.basename(real)
        if name.endswith(".git"):
            name = name[:-4]
    h = hashlib.sha1(real.encode("utf-8", "surrogateescape")).hexdigest()[:8]
    return os.path.join(store.archive_root(), "_repos", f"{name or 'repo'}-{h}", "viewed.jsonl")


# --- fold --------------------------------------------------------------------

class Rec:
    """The folded state of one key: on (last op was mark), n (its last
    event), core, and the sets unioned over its marks since the last unmark:
    aids, branches, wt_branches (branches of marks of an uncommitted unit)
    and views ((view mode, branch) of marks of a whole-view key). Immutable."""
    __slots__ = ("on", "n", "core", "aids", "branches", "wt_branches", "views")

    def __init__(self, on=False, n=0, core=None, aids=frozenset(), branches=frozenset(),
                 wt_branches=frozenset(), views=frozenset()):
        self.on, self.n, self.core = on, n, core
        self.aids, self.branches = frozenset(aids), frozenset(branches)
        self.wt_branches, self.views = frozenset(wt_branches), frozenset(views)

    def fold_dict(self):
        return {"core": self.core, "aids": sorted(self.aids), "branches": sorted(self.branches),
                "wt_branches": sorted(self.wt_branches),
                "views": sorted([list(v) for v in self.views], key=lambda v: (v[0] or "", v[1] or ""))}

    def __eq__(self, o):
        return isinstance(o, Rec) and all(getattr(self, k) == getattr(o, k) for k in self.__slots__)

    def __repr__(self):
        return f"Rec(on={self.on}, n={self.n}, aids={set(self.aids)})"


_EMPTY_SET = frozenset()


class Fold:
    """The log folded: rev (n of the last event), keys {(path, pid): Rec},
    on_by_path {path: frozenset of on pids}, tail (the last TAIL events as
    (n, op, path, pid)). A Fold handed out by load_at is never changed
    afterwards (new events produce a new Fold), so readers need no lock."""

    def __init__(self):
        self.rev = 0
        self.keys = {}
        self.on_by_path = {}
        self.tail = collections.deque(maxlen=TAIL)
        self.ino = None     # the log file this fold was read from
        self.offset = 0     # bytes of it consumed (complete lines)

    def copy(self):
        f = Fold()
        f.rev, f.ino, f.offset = self.rev, self.ino, self.offset
        f.keys = dict(self.keys)
        f.on_by_path = dict(self.on_by_path)
        f.tail = collections.deque(self.tail, maxlen=TAIL)
        return f

    # -- applying --
    def _set(self, key, rec):
        self.keys[key] = rec
        path, pid = key
        s = self.on_by_path.get(path, _EMPTY_SET)
        new = (s | {pid}) if rec.on else (s - {pid})
        if new:
            self.on_by_path[path] = new
        else:
            self.on_by_path.pop(path, None)

    def apply(self, ev):
        """Apply one parsed log line; False when it is not a usable event."""
        n, op = ev.get("n"), ev.get("op")
        if not isinstance(n, int) or isinstance(n, bool):
            return False
        if op == "rev":
            self.rev = max(self.rev, n)
            return True
        path, pid = ev.get("path"), ev.get("pid")
        if not isinstance(path, str) or not isinstance(pid, str) or op not in ("mark", "unmark"):
            return False
        key = (path, pid)
        fold = ev.get("fold")
        old = self.keys.get(key)
        if isinstance(fold, dict):  # a compacted line: the record wholesale
            rec = Rec(op == "mark", n, fold.get("core"), fold.get("aids") or (),
                      fold.get("branches") or (), fold.get("wt_branches") or (),
                      (tuple(v) for v in fold.get("views") or () if isinstance(v, list) and len(v) == 2))
        elif op == "mark":
            ctx = ev.get("ctx") if isinstance(ev.get("ctx"), dict) else {}
            base = old if old is not None and old.on else Rec()
            br, unit = ctx.get("branch"), ctx.get("unit")
            rec = Rec(True, n, ctx.get("core") or (old.core if old else None),
                      base.aids | ({ctx["aid"]} if ctx.get("aid") else _EMPTY_SET),
                      base.branches | ({br} if br else _EMPTY_SET),
                      base.wt_branches | ({br} if br and unit == gitx.WORKTREE else _EMPTY_SET),
                      base.views | ({(ctx.get("view"), br)} if not unit and ctx.get("view") else _EMPTY_SET))
        else:
            rec = Rec(False, n, old.core if old else None)
        self._set(key, rec)
        self.rev = max(self.rev, n)
        if not isinstance(fold, dict):
            self.tail.append((n, op, path, pid))
        return True

    # -- queries --
    def seen(self, path, pid):
        r = self.keys.get((path, pid))
        return bool(r and r.on)

    def last_n(self, path, pid):
        r = self.keys.get((path, pid))
        return r.n if r else 0

    def _others(self, path, pid, exclude):
        """On recs of path with another pid, not in exclude, newest first."""
        res = []
        for p in self.on_by_path.get(path, ()):
            if p != pid and (path, p) not in exclude:
                res.append((p, self.keys[(path, p)]))
        res.sort(key=lambda x: -x[1].n)
        return res

    def alias(self, path, pid, aid, core, exclude):
        """(path, p): an on key of the same logical commit (aid) with the same
        changed lines (core) and another pid, not a branch commit's unit;
        else None. Makes a rebased-next-to-a-hunk unit read."""
        if not core or not aid:
            return None
        for p, r in self._others(path, pid, exclude):
            if aid in r.aids and r.core == core:
                return (path, p)
        return None

    def rb_unit(self, path, pid, aid, exclude):
        """Read before, at another version: an on key of the same path
        marked from the same logical commit (aid), not a branch commit's unit."""
        return bool(aid) and any(aid in r.aids for _, r in self._others(path, pid, exclude))

    def rb_worktree(self, path, pid, branch, exclude):
        """The uncommitted unit was read before at another version on this branch."""
        return bool(branch) and any(branch in r.wt_branches
                                    for _, r in self._others(path, pid, exclude))

    def rb_view(self, paths, pid, view, branch):
        """A whole-view key of this view mode and branch was marked for one
        of paths at another version (views without pieces)."""
        if not branch:
            return False
        for q in dict.fromkeys(p for p in paths if p):
            if any((view, branch) in r.views for _, r in self._others(q, pid, ())):
                return True
        return False

    def since(self, rev):
        """Events (n, op, path, pid) after rev, oldest first; None when the
        tail no longer reaches back to rev + 1."""
        if rev >= self.rev:
            return []
        evs = [e for e in self.tail if e[0] > rev]
        if not evs or evs[0][0] != rev + 1:
            return None
        return evs


# --- reading -----------------------------------------------------------------

_CACHE = {}
_CACHE_LOCK = threading.Lock()


def _parse(line):
    try:
        ev = json.loads(line.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return ev if isinstance(ev, dict) else None


def _consume(fold, data, incremental):
    """Apply data's complete lines to fold (in place); False when an
    incremental read does not continue the fold (refold from zero)."""
    cut = data.rfind(b"\n")
    if cut < 0:
        return True
    bad, first = 0, incremental
    for line in data[:cut].split(b"\n"):
        if not line.strip():
            continue
        ev = _parse(line)
        if ev is None or not isinstance(ev.get("n"), int):
            bad += 1  # a torn line (a writer died mid-line) or junk
            continue
        if first:
            if ev.get("n") != fold.rev + 1:
                return False
            first = False
        if not fold.apply(ev):
            bad += 1
    fold.offset += cut + 1
    if bad:
        sys.stderr.write(f"deck: skipped {bad} unreadable line(s) in the viewed history\n")
    return True


def load_at(common):
    """The Fold of common's log, read incrementally and cached. A missing
    log with a mirror present is restored from the mirror first."""
    path = log_path(common)
    if not os.path.exists(path):
        restore_at(common)
    with _CACHE_LOCK:
        old = _CACHE.get(path)
        try:
            fh = open(path, "rb")
        except FileNotFoundError:
            f = Fold()
            _CACHE[path] = f
            return f
        with fh:
            st = os.fstat(fh.fileno())
            f = None
            if old is not None and old.ino == st.st_ino and st.st_size >= old.offset:
                if st.st_size == old.offset:
                    return old
                ok = True
                if old.offset > 0:
                    fh.seek(old.offset - 1)
                    ok = fh.read(1) == b"\n"
                if ok:
                    f = old.copy()
                    if not _consume(f, fh.read(st.st_size - old.offset), True):
                        f = None
            if f is None:  # new inode, shrunk, or not a continuation: refold
                f = Fold()
                f.ino = st.st_ino
                fh.seek(0)
                _consume(f, fh.read(st.st_size), False)
        _CACHE[path] = f
        return f


def load(wt):
    return load_at(gitx.git_common_dir(wt))


def rev_at(common):
    """n of the log's last event (0 when empty): a stat when nothing changed."""
    return load_at(common).rev


def restore_at(common):
    """Recreate a missing log from its mirror (under the lock); True when done."""
    path, mirror = log_path(common), mirror_path(common)
    if os.path.exists(path) or not os.path.exists(mirror):
        return False
    with store.flock(lock_path(common)):
        if os.path.exists(path):
            return False
        try:
            with open(mirror, encoding="utf-8", errors="surrogateescape") as f:
                text = f.read()
        except OSError:
            return False
        store.atomic_write(path, text)
        return True


# --- writing -----------------------------------------------------------------

def _append_bytes(path, data, sync):
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        size = os.fstat(fd).st_size
        if size:
            with open(path, "rb") as r:
                r.seek(size - 1)
                if r.read(1) != b"\n":
                    data = b"\n" + data  # end a torn line, so it is skipped alone
        os.write(fd, data)
        if sync:
            os.fsync(fd)
    finally:
        os.close(fd)


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def append(wt, op, keys, ctx_for, client=None, common=None):
    """Append one event per key ({path, pid, unit?}) with op 'mark' or
    'unmark'; ctx_for(key) gives its ctx dict (None values are left out).
    Returns (n0, rev): the first event's n and the log's rev after. client
    is the writing page's id; it is not stored."""
    if op not in ("mark", "unmark"):
        raise ValueError(f"bad op {op!r}")
    common = common or gitx.git_common_dir(wt)
    path = log_path(common)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with store.flock(lock_path(common)):
        fold = load_at(common)
        n0 = fold.rev + 1
        t = _now()
        lines = []
        for i, k in enumerate(keys):
            ev = {"n": n0 + i, "t": t, "op": op, "path": k["path"], "pid": k["pid"]}
            ctx = {a: v for a, v in (ctx_for(k) or {}).items() if v is not None}
            if ctx:
                ev["ctx"] = ctx
            lines.append(json.dumps(ev, ensure_ascii=False, separators=(",", ":")))
        data = ("\n".join(lines) + "\n").encode("utf-8", "surrogateescape") if lines else b""
        if data:
            _append_bytes(path, data, True)
            mirror = mirror_path(common)
            try:
                if os.path.exists(mirror):
                    _append_bytes(mirror, data, False)
                else:  # first write there: the whole history, not just this batch
                    with open(path, encoding="utf-8", errors="surrogateescape") as f:
                        store.atomic_write(mirror, f.read())
            except OSError:
                pass  # the mirror is best effort
        fold = load_at(common)
        try:
            big = os.path.getsize(path) > MAX_BYTES or (
                os.path.exists(mirror_path(common)) and os.path.getsize(mirror_path(common)) > MAX_BYTES)
        except OSError:
            big = False
        if big:
            compact_at(common)
        return n0, fold.rev


def compact_text(fold):
    """The compacted log of fold: a rev header, then each key's last state."""
    out = [json.dumps({"n": fold.rev, "op": "rev"}, separators=(",", ":"))]
    for (path, pid), r in sorted(fold.keys.items(), key=lambda kv: kv[1].n):
        out.append(json.dumps({"n": r.n, "op": "mark" if r.on else "unmark", "path": path,
                               "pid": pid, "fold": r.fold_dict()},
                              ensure_ascii=False, separators=(",", ":")))
    return "\n".join(out) + "\n"


def compact_at(common):
    """Rewrite the log, and its mirror, as one line per key ever touched
    (same fold, same rev), each atomically."""
    with store.flock(lock_path(common)):
        fold = load_at(common)
        text = compact_text(fold)
        store.atomic_write(log_path(common), text)
        try:
            store.atomic_write(mirror_path(common), text)
        except OSError:
            pass
        return load_at(common)


def compact(wt, max_bytes=MAX_BYTES):
    """Compact wt's log when it or its mirror is over max_bytes; True when done."""
    common = gitx.git_common_dir(wt)
    sizes = []
    for p in (log_path(common), mirror_path(common)):
        try:
            sizes.append(os.path.getsize(p))
        except OSError:
            sizes.append(0)
    if max(sizes) <= max_bytes:
        return False
    compact_at(common)
    return True


def branch(wt):
    """The branch marks are recorded against: current, or the one a paused
    rebase/bisect is on; None when detached."""
    return gitx.current_branch(wt) or store.paused_branch(wt)


# --- views -------------------------------------------------------------------

def _parent1(wt, sha):
    try:
        return gitx.run(wt, ["rev-parse", "--verify", "--quiet", sha + "^1"]).strip() or None
    except gitx.GitError:
        return None


def view_units(wt, mode, base, target, *, frm=None, to=None, mb=None):
    """Which units make up a view's diff:
    {commits: [sha] newest first | None (no pieces), uncommitted: [unit] |
    None, single: sha | 'worktree' | None, branch_set: [sha] | None}.
    base/target are the view's resolved diff ends (target the snapshot
    tree in worktree views)."""
    W = gitx.WORKTREE
    head = gitx.head(wt)
    bset = (gitx.rev_list(wt, head, [mb] if mb else []) if head else [])
    v = {"commits": None, "uncommitted": None, "single": None, "branch_set": bset, "mode": mode,
         "covers": None}

    def uncommitted():
        return gitx.patch_ids(wt, head or gitx.empty_tree(wt), target)

    foreign_check = True
    if mode == "worktree":
        if head:
            v["commits"], v["uncommitted"] = bset, uncommitted()
    elif mode == "head":
        v["commits"] = bset
    elif mode == "commits":
        if frm == W:
            v["commits"], v["uncommitted"], v["single"] = [], uncommitted(), W
        elif to == W:
            p1 = _parent1(wt, frm)
            v["commits"] = gitx.rev_list(wt, head, [p1] if p1 else [])
            v["uncommitted"] = uncommitted()
        elif frm == to:
            u = gitx.commit_units(wt, [frm]).get(frm)
            if u and not u["merge"]:
                v["commits"], v["single"] = [frm], frm
                foreign_check = False  # commit_range checked it is on the branch
            else:
                p1 = _parent1(wt, frm)
                v["commits"] = gitx.rev_list(wt, frm, [p1] if p1 else [])
        else:
            p1 = _parent1(wt, frm)
            v["commits"] = gitx.rev_list(wt, to, [p1] if p1 else [])
    cs = v["commits"]
    if cs is not None and foreign_check:
        # A view reaching outside the branch (a "merge develop in" commit,
        # a range across one) or over the cap has no pieces.
        if bset is None or not set(cs) <= set(bset):
            v["commits"] = None
    if v["commits"]:
        units = gitx.commit_units(wt, v["commits"])
        if any(units.get(c) is None or units[c]["files"] is None for c in v["commits"]):
            v["commits"] = None  # an unknown merge: its pieces can't be told apart
    if v["commits"] is None:
        if cs and bset:
            # Without pieces, a mark here still covers the branch commits'
            # (known) units in it, and the uncommitted change: write-only,
            # so clicking a sync merge (or a range across one) and marking
            # its files reads those commits in the graph.
            on = set(bset)
            mine = [c for c in cs if c in on]
            units = gitx.commit_units(wt, mine) if mine else {}
            mine = [c for c in mine if units.get(c) and units[c]["files"] is not None]
            if mine or v["uncommitted"]:
                v["covers"] = {"commits": mine, "uncommitted": v["uncommitted"]}
        v["uncommitted"] = None
    return v


def _exclude(wt, bset):
    """Keys of every unit of every branch commit: a marked key that is a
    branch commit's own unit says nothing about another commit."""
    if not bset:
        return frozenset()
    units = gitx.commit_units(wt, bset)
    return frozenset((u["path"], u["pid"]) for c in bset
                     for u in ((units.get(c) or {}).get("files") or ()))


def _unit_state(fold, uid, aid, u, exclude, branch_name):
    """{seen, n, rb, via, adopt} of one unit (a commit's, or uid 'worktree').
    adopt: the unit's key is on but was never marked as this commit's (no
    aid, or no core: e.g. marked while uncommitted, then committed); the
    page re-marks it with this unit (implied), so the commit's later
    rebased or amended versions find it (alias, rb)."""
    path, pid = u["path"], u["pid"]
    via = None
    adopt = False
    if uid == gitx.WORKTREE:
        rb = fold.rb_worktree(path, pid, branch_name, exclude)
    else:
        al = fold.alias(path, pid, aid, u.get("core"), exclude)
        if al:
            via = {"path": al[0], "pid": al[1], "n": fold.last_n(*al)}
        rb = via is None and fold.rb_unit(path, pid, aid, exclude)
        r = fold.keys.get((path, pid))
        adopt = bool(aid and r is not None and r.on
                     and (aid not in r.aids or (u.get("core") and r.core != u["core"])))
    return {"seen": fold.seen(path, pid), "n": fold.last_n(path, pid), "rb": rb, "via": via,
            "adopt": adopt}


def _seq(wt, commits, uncommitted):
    """(unit id, aid, units) newest first, the uncommitted change first."""
    W = gitx.WORKTREE
    seq = []
    if uncommitted is not None:
        seq.append((W, None, uncommitted))
    units = gitx.commit_units(wt, commits) if commits else {}
    for c in commits or ():
        seq.append((c, units[c]["aid"], units[c]["files"] or []))
    return seq


def _walk(f, seq, fold, exclude, branch_name):
    """The units of seq that make up file f's change, newest first,
    following renames back (a file born in a commit stops there)."""
    names, out = {f["path"]}, []
    for uid, aid, ufiles in seq:
        hit = [u for u in ufiles if u["path"] in names or u["oldPath"] in names]
        for u in hit:
            out.append(dict({"unit": uid, "path": u["path"], "pid": u["pid"]},
                            **_unit_state(fold, uid, aid, u, exclude, branch_name)))
        for u in hit:
            if u["status"] == "added":
                names.discard(u["path"])  # born here: older history is another file's
            elif u["oldPath"] != u["path"]:
                names.discard(u["path"])
                names.add(u["oldPath"])
        if not names:
            break
    return out


def review_files(wt, files, view, fold, branch_name):
    """Set f["pid"] (kept) and f["review"] on each build_diff file, and
    drop its internal core:
    review = {pid, unit, seen, n, rb, pieces: null | [piece], covers:
    null | [piece]}, piece = {unit, path, pid, seen, n, rb, via, adopt},
    newest first. covers (views without pieces only): the branch's units
    in the file's change, which a mark writes too but the file's state
    does not rest on."""
    known = view.get("commits") is not None
    seq = _seq(wt, view["commits"], view.get("uncommitted")) if known else []
    cov = view.get("covers")
    cseq = _seq(wt, cov["commits"], cov.get("uncommitted")) if cov and not known else []
    exclude = _exclude(wt, view.get("branch_set")) if seq or cseq else frozenset()
    mode = view.get("mode")
    for f in files:
        f.pop("core", None)
        pid = f.get("pid")
        if not pid:
            f["review"] = None
            continue
        pieces = (_walk(f, seq, fold, exclude, branch_name) or None) if known else None
        covers = (_walk(f, cseq, fold, exclude, branch_name) or None) if cseq else None
        if pieces is not None:
            rb = False  # the page derives it from the unseen pieces
        elif mode == "commits":
            # Another commit or range is not another version of this one:
            # only a covered unit read at another version counts.
            rb = any(c["rb"] for c in covers or () if not c["seen"] and c["via"] is None)
        else:
            rb = fold.rb_view([f["path"], f.get("oldPath")], pid, mode, branch_name)
        f["review"] = {"pid": pid, "unit": view.get("single"), "seen": fold.seen(f["path"], pid),
                       "n": fold.last_n(f["path"], pid), "rb": rb, "pieces": pieces,
                       "covers": covers}
    return files


def graph_payload(wt, limit=1000, uncommitted=True):
    """The /api/graph payload: merge-base..HEAD as nodes with
    refs and per-unit review state, plus the uncommitted pseudo-node.
    uncommitted False skips the worktree snapshot (worktree None,
    worktreeChecked false): a reload for moved refs keeps the last one."""
    mb, found = gitx.merge_base_found(wt)
    head = gitx.head(wt)
    br = branch(wt)
    cur = gitx.current_branch(wt)
    fold = load(wt)
    nodes, truncated, hidden = gitx.graph(wt, mb, "HEAD", limit) if head else ([], False, 0)
    bset = gitx.rev_list(wt, head, [mb] if mb else []) if head else []
    exclude = _exclude(wt, bset)
    units = gitx.commit_units(wt, [n["sha"] for n in nodes])
    refs = gitx.refs(wt) if head else {}

    def labels(sha):
        out = []
        for r in refs.get(sha, ()):
            r = dict(r)
            if r["kind"] == "branch" and r["name"] == cur:
                r["kind"] = "current"
            out.append(r)
        return out

    def unit_payload(uid, aid, u):
        return dict({"path": u["path"], "oldPath": u["oldPath"], "status": u["status"],
                     "pid": u["pid"]}, **_unit_state(fold, uid, aid, u, exclude, br))

    for n in nodes:
        cu = units.get(n["sha"])
        n["refs"] = labels(n["sha"])
        if n["sha"] == head:
            n["refs"].insert(0, {"name": "HEAD", "kind": "head"})
        n["units"] = (None if cu is None or cu["files"] is None
                      else [unit_payload(n["sha"], cu["aid"], u) for u in cu["files"]])
    worktree = None
    snap = htree = None
    if uncommitted:
        snap = gitx.snapshot(wt)
        htree = gitx.tree_of(wt, head) if head else gitx.empty_tree(wt)
    if snap != htree:
        worktree = {"units": [unit_payload(gitx.WORKTREE, None, u)
                              for u in gitx.patch_ids(wt, head or gitx.empty_tree(wt), snap)]}
    return {"wt": wt, "baseRef": gitx.base_ref(wt), "baseFound": found, "base": mb, "head": head,
            "branch": br, "rev": fold.rev, "truncated": truncated, "hidden": hidden,
            "baseRefs": labels(mb) if mb else [], "worktree": worktree,
            "worktreeChecked": bool(uncommitted), "nodes": nodes}
