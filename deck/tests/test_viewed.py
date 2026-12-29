import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from deck import gitx, server, viewed
from deck.tests.test_gitx import commit, dated, git, make_repo, write

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
PID = "a" * 40
PID2 = "b" * 40
PID3 = "c" * 40


def lines(n=40, **edits):
    """n numbered lines; edits {index: text} replace some (1-based)."""
    out = [f"line {i}\n" for i in range(1, n + 1)]
    for k, v in edits.items():
        out[int(k[1:]) - 1] = v + "\n"
    return "".join(out)


class _Archive(unittest.TestCase):
    def setUp(self):
        gitx.clear_caches()
        self.archive = tempfile.mkdtemp(prefix="deck-arch-")
        self._arch = os.environ.get("DECK_ARCHIVE_DIR")
        os.environ["DECK_ARCHIVE_DIR"] = self.archive
        self._base = os.environ.get("DECK_BASE")
        os.environ["DECK_BASE"] = "main"

    def tearDown(self):
        shutil.rmtree(self.archive, ignore_errors=True)
        for k, v in (("DECK_ARCHIVE_DIR", self._arch), ("DECK_BASE", self._base)):
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


class LogTest(_Archive):
    """The log: fold, incremental reads, appends, compaction, mirror."""

    def setUp(self):
        super().setUp()
        self.common = tempfile.mkdtemp(prefix="deck-common-")
        self.addCleanup(shutil.rmtree, self.common, True)

    def add(self, op, keys, ctx=None):
        return viewed.append(None, op, [{"path": p, "pid": pid} for p, pid in keys],
                             lambda k: ctx or {}, common=self.common)

    def fresh(self):
        viewed._CACHE.clear()
        return viewed.load_at(self.common)

    def test_fold_mark_unmark_latest_wins_and_rev(self):
        self.assertEqual(viewed.rev_at(self.common), 0)
        self.assertEqual(self.add("mark", [("f", PID)], {"aid": "a1", "branch": "b1", "unit": "c" * 40,
                                                         "core": "k"}), (1, 1))
        self.add("mark", [("f", PID)], {"aid": "a2", "branch": "b2", "unit": "worktree"})
        self.add("mark", [("f", PID2), ("g", PID)], {"view": "head", "branch": "b1"})
        f = viewed.load_at(self.common)
        self.assertEqual(f.rev, 4)
        r = f.keys[("f", PID)]
        self.assertTrue(r.on)
        self.assertEqual(r.n, 2)
        self.assertEqual(r.core, "k")
        self.assertEqual(r.aids, {"a1", "a2"})
        self.assertEqual(r.branches, {"b1", "b2"})
        self.assertEqual(r.wt_branches, {"b2"})
        self.assertEqual(f.keys[("f", PID2)].views, {("head", "b1")})
        self.assertEqual(f.on_by_path["f"], {PID, PID2})
        n0, rev = self.add("unmark", [("f", PID)])
        self.assertEqual((n0, rev), (5, 5))
        f = viewed.load_at(self.common)
        r = f.keys[("f", PID)]
        self.assertFalse(r.on)
        self.assertEqual(r.n, 5)  # an unmarked key keeps its n
        self.assertEqual(r.aids, set())
        self.assertEqual(f.on_by_path["f"], {PID2})
        self.assertFalse(f.seen("f", PID))
        self.assertEqual(f.last_n("f", PID), 5)
        self.assertEqual(f.last_n("nope", PID), 0)
        # a fresh read folds to the same state
        g = self.fresh()
        self.assertEqual(g.keys, f.keys)
        self.assertEqual(g.rev, 5)

    def test_torn_line_skipped_and_next_append_newline(self):
        self.add("mark", [("f", PID)])
        path = viewed.log_path(self.common)
        with open(path, "ab") as fh:
            fh.write(b'{"n":2,"op":"mark","pa')  # a writer died mid-line
        f = viewed.load_at(self.common)
        self.assertEqual(f.rev, 1)  # the partial line is not consumed
        n0, rev = self.add("mark", [("g", PID)])
        self.assertEqual((n0, rev), (2, 2))
        with open(path, "rb") as fh:
            data = fh.read().split(b"\n")
        self.assertEqual(data[1], b'{"n":2,"op":"mark","pa')  # ended by the next append
        self.assertEqual(json.loads(data[2])["path"], "g")
        f = self.fresh()
        self.assertEqual(f.rev, 2)
        self.assertTrue(f.seen("g", PID))

    def test_incremental_read_and_inode_change(self):
        self.add("mark", [("f", PID)])
        a = viewed.load_at(self.common)
        self.assertIs(viewed.load_at(self.common), a)  # nothing new: the same fold
        self.add("mark", [("g", PID)])
        b = viewed.load_at(self.common)
        self.assertIsNot(a, b)
        self.assertFalse(a.seen("g", PID))  # a handed-out fold never changes
        self.assertTrue(b.seen("g", PID))
        self.assertEqual(b.ino, a.ino)
        self.assertGreater(b.offset, a.offset)
        # Same inode, same length so far, different history (n does not
        # continue): the n == rev + 1 check refolds from zero.
        path = viewed.log_path(self.common)
        with open(path, "rb") as fh:
            old = fh.read()
        new = old.replace(b'"path":"f"', b'"path":"h"').replace(b'"path":"g"', b'"path":"i"')
        new += b'{"n":7,"op":"mark","path":"j","pid":"' + PID.encode() + b'"}\n'
        with open(path, "r+b") as fh:
            fh.write(new)
        c = viewed.load_at(self.common)
        self.assertEqual(c.rev, 7)
        self.assertFalse(c.seen("f", PID))
        self.assertTrue(c.seen("h", PID) and c.seen("j", PID))
        # a new inode (atomic replace): refold
        tmp = path + ".new"
        with open(tmp, "wb") as fh:
            fh.write(b'{"n":1,"op":"mark","path":"z","pid":"' + PID.encode() + b'"}\n')
        os.replace(tmp, path)
        d = viewed.load_at(self.common)
        self.assertEqual(d.rev, 1)
        self.assertEqual(set(d.keys), {("z", PID)})

    def test_concurrent_appends(self):
        code = ("import sys; from deck import viewed\n"
                "for i in range(200):\n"
                "    viewed.append(None, 'mark', [{'path': sys.argv[2] + str(i), 'pid': '" + PID + "'}],"
                " lambda k: {}, common=sys.argv[1])\n")
        env = dict(os.environ, PYTHONPATH=ROOT)
        ps = [subprocess.Popen([sys.executable, "-c", code, self.common, w], env=env, cwd=ROOT)
              for w in ("a", "b")]
        for p in ps:
            self.assertEqual(p.wait(timeout=120), 0)
        with open(viewed.log_path(self.common), "rb") as fh:
            evs = [json.loads(x) for x in fh.read().splitlines()]
        self.assertEqual(len(evs), 400)
        self.assertEqual([e["n"] for e in evs], list(range(1, 401)))
        self.assertEqual(self.fresh().rev, 400)

    def test_compact_keeps_state(self):
        self.add("mark", [("f", PID)], {"aid": "a1", "branch": "b", "unit": "c" * 40, "core": "k"})
        self.add("mark", [("f", PID)], {"aid": "a2"})
        self.add("unmark", [("g", PID)])
        self.add("mark", [("h", PID2)], {"view": "worktree", "branch": "b"})
        self.add("mark", [("w", PID3)], {"unit": "worktree", "branch": "b"})
        self.add("unmark", [("h", PID2)])
        self.add("mark", [("h", PID2)], {"view": "head", "branch": "b"})
        before = self.fresh()
        viewed.compact_at(self.common)
        after = self.fresh()
        self.assertEqual(after.rev, before.rev)
        self.assertEqual(after.keys, before.keys)
        self.assertEqual(after.keys[("g", PID)].n, 3)  # unmarked keys keep n
        with open(viewed.log_path(self.common)) as a, open(viewed.mirror_path(self.common)) as m:
            text = a.read()
            self.assertEqual(text, m.read())  # the mirror is compacted too
        self.assertEqual(len(text.splitlines()), 1 + 4)
        # appends continue the compacted log
        self.assertEqual(self.add("mark", [("q", PID)])[0], before.rev + 1)

    def test_append_compacts_past_the_limit(self):
        from unittest import mock
        with mock.patch.object(viewed, "MAX_BYTES", 600):
            for i in range(10):
                self.add("mark", [("f", PID)], {"aid": f"a{i}"})
        with open(viewed.log_path(self.common)) as fh:
            first = json.loads(fh.readline())
        self.assertEqual(first["op"], "rev")
        f = self.fresh()
        self.assertEqual(f.rev, 10)
        self.assertEqual(len(f.keys[("f", PID)].aids), 10)

    def test_mirror_and_restore(self):
        self.add("mark", [("f", PID)])
        self.add("mark", [("g", PID)])
        mirror = viewed.mirror_path(self.common)
        self.assertTrue(mirror.startswith(os.path.join(self.archive, "_repos")))
        with open(viewed.log_path(self.common)) as a, open(mirror) as m:
            self.assertEqual(a.read(), m.read())
        os.unlink(viewed.log_path(self.common))
        f = self.fresh()  # restored from the mirror
        self.assertEqual(f.rev, 2)
        self.assertTrue(os.path.exists(viewed.log_path(self.common)))
        self.assertEqual(self.add("mark", [("h", PID)]), (3, 3))

    def test_since_tail(self):
        for i in range(5):
            self.add("mark" if i % 2 == 0 else "unmark", [(f"p{i}", PID)])
        f = viewed.load_at(self.common)
        self.assertEqual(f.since(5), [])
        self.assertEqual(f.since(3), [(4, "unmark", "p3", PID), (5, "mark", "p4", PID)])
        from unittest import mock
        with mock.patch.object(viewed, "TAIL", 2):
            g = self.fresh()
        self.assertEqual(len(g.tail), 2)
        self.assertIsNone(g.since(1))  # the tail no longer reaches n = 2
        self.assertEqual(len(g.since(3)), 2)

    def test_mirror_name(self):
        repo = make_repo({"a": "a\n"})
        common = gitx.git_common_dir(repo)
        m = viewed.mirror_path(common)
        self.assertRegex(os.path.basename(os.path.dirname(m)),
                         "^" + os.path.basename(repo) + "-[0-9a-f]{8}$")


# --- derivation ----------------------------------------------------------------

def file_state(r):
    """review.js fileState, from a fresh review payload."""
    if r is None:
        return "none"
    P = r["pieces"]
    if P is None:
        return "viewed" if r["seen"] else ("changed" if r["rb"] else "unread")
    seen = [p["seen"] or p["via"] is not None for p in P]
    k = sum(seen)
    unseen_n = max([p["n"] for p, s in zip(P, seen) if not s], default=0)
    if k == len(P) or (r["seen"] and r["n"] > unseen_n):
        return "viewed"
    if any(p["rb"] for p, s in zip(P, seen) if not s):
        return "changed"
    return "partly" if k else "unread"


def node_state(units):
    if units is None:
        return "unknown"
    if not units:
        return "empty"
    seen = [u["seen"] or u["via"] is not None for u in units]
    if all(seen):
        return "read"
    if any(u["rb"] for u, s in zip(units, seen) if not s):
        return "changed"
    return "partly" if any(seen) else "unread"


class ReviewTest(_Archive):
    """Pieces, propagation and the alias / changed-since-viewed rules."""

    def setUp(self):
        super().setUp()
        self.t = 1_700_000_000
        self.wt = make_repo({"f": lines(), "g": lines(), "x": "x\n"})
        self.app = server.App(repo=self.wt)
        git(self.wt, "checkout", "-q", "-b", "feat")

    def tick(self):
        self.t += 10
        return self.t

    def cdate(self):
        """Env for rewriting commands: a new committer date, the author's kept."""
        return {"GIT_COMMITTER_DATE": f"@{self.tick()} +0000"}

    def c(self, files, msg="c"):
        return commit(self.wt, files, msg, when=self.tick())

    def view(self, mode="head", frm=None, to=None):
        d = server.diff_payload(self.app, self.wt, {"mode": mode, "from": frm, "to": to})
        return {f["path"]: f["review"] for f in d["files"]}

    def graph(self):
        g = viewed.graph_payload(self.wt)
        return g, {n["sha"]: n for n in g["nodes"]}

    def keys(self, r, path, unmark=False):
        out = {}
        for p in (r["pieces"] or []) + (r.get("covers") or []):
            out[(p["path"], p["pid"])] = {"path": p["path"], "pid": p["pid"], "unit": p["unit"]}
            if unmark and p["via"]:
                out.setdefault((p["via"]["path"], p["via"]["pid"]),
                               {"path": p["via"]["path"], "pid": p["via"]["pid"]})
        out.setdefault((path, r["pid"]), {"path": path, "pid": r["pid"], "unit": r["unit"]})
        return list(out.values())

    def mark(self, path, mode="head", frm=None, to=None, on=True):
        r = self.view(mode, frm, to)[path]
        v = {"mode": mode}
        if frm:
            v["from"] = frm
        if to:
            v["to"] = to
        return server.write_viewed(self.app, self.wt, {"mark": on, "client": "t", "view": v,
                                                       "keys": self.keys(r, path, not on)})

    def mark_node(self, sha, on=True):
        _, nodes = self.graph()
        keys = [{"path": u["path"], "pid": u["pid"], "unit": sha} for u in nodes[sha]["units"]]
        server.write_viewed(self.app, self.wt, {"mark": on, "client": "t", "keys": keys,
                                                "view": {"mode": "commits", "from": sha, "to": sha}})

    def adopt(self):
        """The page's implied re-marks of units read but not as their
        commit's (files.adoptUnits / markImplied); the keys written."""
        _, nodes = self.graph()
        keys = [{"path": u["path"], "pid": u["pid"], "unit": sha} for sha, n in nodes.items()
                for u in (n["units"] or []) if u["adopt"]]
        for r in self.view().values():
            keys += [{"path": p["path"], "pid": p["pid"], "unit": p["unit"]}
                     for p in (r["pieces"] or []) if p["adopt"]]
        if keys:
            server.write_viewed(self.app, self.wt, {"mark": True, "client": "t", "keys": keys,
                                                    "implied": True, "view": {"mode": "head"}})
        return keys

    def state(self, path, mode="head", frm=None, to=None):
        return file_state(self.view(mode, frm, to)[path])

    def nstate(self, sha):
        _, nodes = self.graph()
        return node_state(nodes[sha]["units"])

    def units_of(self, r):
        return [p["unit"] for p in r["pieces"]]

    # -- pieces and propagation --
    def test_review_pieces_and_propagation(self):
        c1 = self.c({"f": lines(l5="five")})
        c2 = self.c({"f": lines(l5="five", l30="thirty"), "g": lines(l2="two")})
        write(self.wt, "g", lines(l2="two", l9="nine"))
        head = self.view("head")
        self.assertEqual(self.units_of(head["f"]), [c2, c1])
        self.assertIsNone(head["f"]["unit"])
        wtv = self.view("worktree")
        self.assertEqual(self.units_of(wtv["g"]), ["worktree", c2])
        one = self.view("commits", c1, c1)["f"]
        self.assertEqual(one["unit"], c1)
        self.assertEqual([(p["unit"], p["pid"]) for p in one["pieces"]], [(c1, one["pid"])])
        self.assertEqual(self.state("f"), "unread")
        self.mark("f")  # the HEAD view marks every commit's piece of f
        self.assertEqual(self.state("f"), "viewed")
        self.assertEqual(self.state("f", "commits", c1, c1), "viewed")
        self.assertEqual(self.state("f", "commits", c2, c2), "viewed")
        self.assertEqual(self.nstate(c1), "read")
        self.assertEqual(self.nstate(c2), "partly")  # g not yet
        self.mark("f", "commits", c1, c1, on=False)  # unmark one commit's piece
        self.assertEqual(self.state("f"), "partly")
        self.assertEqual(self.nstate(c1), "unread")
        # the uncommitted node and a to=worktree range
        g, _ = self.graph()
        self.assertEqual([u["path"] for u in g["worktree"]["units"]], ["g"])
        rng = self.view("commits", c2, "worktree")
        self.assertEqual(self.units_of(rng["g"]), ["worktree", c2])
        only = self.view("commits", "worktree", "worktree")
        self.assertEqual(only["g"]["unit"], "worktree")
        self.assertEqual(len(only["g"]["pieces"]), 1)
        self.assertEqual(only["g"]["pieces"][0]["pid"], g["worktree"]["units"][0]["pid"])

    def test_own_key_wins(self):
        # case 10: reviewed uncommitted, then committed in two parts
        c1 = self.c({"f": lines(l5="five")})
        write(self.wt, "f", lines(l5="five", l10="ten", l30="thirty"))
        self.mark("f", "worktree")
        self.assertEqual(self.state("f", "worktree"), "viewed")
        c3 = self.c({"f": lines(l5="five", l10="ten")})
        c4 = self.c({"f": lines(l5="five", l10="ten", l30="thirty")})
        self.assertEqual(self.state("f", "worktree"), "viewed")
        self.assertEqual(self.state("f", "head"), "viewed")
        self.assertEqual(self.nstate(c3), "unread")  # until the page's implied marks
        self.assertEqual(self.nstate(c1), "read")
        # a piece unmarked after the own mark defeats it
        self.mark_node(c3)
        self.mark_node(c3, on=False)
        self.assertEqual(self.state("f", "head"), "partly")
        del c4

    def test_own_key_wins_for_a_range_with_the_same_net_change(self):
        c0 = self.c({"f": lines(l5="five")})
        self.mark("f", "commits", c0, c0)
        self.c({"f": lines(l5="five", l20="debug")})
        c2 = self.c({"f": lines(l5="five")})
        r = self.view("commits", c0, c2)["f"]
        self.assertEqual(len(r["pieces"]), 3)
        self.assertEqual(file_state(r), "viewed")  # its own key is c0's change

    # -- changed since viewed --
    def test_case2_edit_after_worktree_mark_is_changed(self):
        self.c({"f": lines(l5="five")})
        write(self.wt, "f", lines(l5="five", l10="ten"))
        self.mark("f", "worktree")
        write(self.wt, "f", lines(l5="five", l10="TEN"))
        r = self.view("worktree")["f"]
        self.assertEqual(r["pieces"][0]["unit"], "worktree")
        self.assertTrue(r["pieces"][0]["rb"])
        self.assertEqual(file_state(r), "changed")
        g, _ = self.graph()
        self.assertEqual(node_state(g["worktree"]["units"]), "changed")

    def test_case3_committed_worktree_mark_is_read(self):
        self.c({"f": lines(l5="five")})
        write(self.wt, "f", lines(l5="five", l10="ten"))
        self.mark("f", "worktree")
        c3 = self.c({})
        self.assertEqual(self.nstate(c3), "read")
        self.assertEqual(self.state("f", "head"), "viewed")
        self.assertEqual(self.state("f", "worktree"), "viewed")
        g, _ = self.graph()
        self.assertIsNone(g["worktree"])
        write(self.wt, "f", lines(l5="five", l10="ten", l20="twenty"))
        g, _ = self.graph()
        self.assertEqual(node_state(g["worktree"]["units"]), "unread")  # not changed: the old key is c3's
        self.assertEqual(self.state("f", "worktree"), "partly")

    def _worktree_marked_then_committed(self):
        write(self.wt, "f", lines(l20="twenty"))
        self.mark("f", "worktree")
        c1 = self.c({})
        self.assertEqual(self.nstate(c1), "read")
        _, nodes = self.graph()
        self.assertTrue(nodes[c1]["units"][0]["adopt"])  # read, but never as c1's
        self.assertEqual({(k["path"], k["unit"]) for k in self.adopt()}, {("f", c1)})
        self.assertEqual(self.adopt(), [])  # adopted: nothing more to write
        return c1

    def test_worktree_mark_committed_then_rebased_is_read_by_alias(self):
        self._worktree_marked_then_committed()
        git(self.wt, "checkout", "-q", "main")
        commit(self.wt, {"f": lines(l18="eighteen")}, "up", when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        git(self.wt, "rebase", "-q", "main", env=self.cdate())
        c1b = gitx.head(self.wt)
        _, nodes = self.graph()
        self.assertIsNotNone(nodes[c1b]["units"][0]["via"])
        self.assertEqual(node_state(nodes[c1b]["units"]), "read")
        self.assertEqual(self.state("f"), "viewed")

    def test_worktree_mark_committed_then_amended_is_changed(self):
        self._worktree_marked_then_committed()
        write(self.wt, "f", lines(l20="TWENTY"))
        git(self.wt, "commit", "-q", "-a", "--amend", "--no-edit", env=self.cdate())
        c1b = gitx.head(self.wt)
        self.assertEqual(self.nstate(c1b), "changed")
        self.assertEqual(self.state("f"), "changed")

    def test_case4_amend_is_changed(self):
        c1 = self.c({"f": lines(l5="five")})
        self.c({"f": lines(l5="five", l30="thirty")})
        self.mark("f")
        write(self.wt, "f", lines(l5="five", l30="THIRTY"))
        git(self.wt, "commit", "-q", "-a", "--amend", "--no-edit", env=self.cdate())
        c2b = gitx.head(self.wt)
        self.assertEqual(self.nstate(c2b), "changed")
        self.assertEqual(self.nstate(c1), "read")
        self.assertEqual(self.state("f"), "changed")

    def _rebase(self, upstream_edit):
        c1 = self.c({"f": lines(l20="twenty")})
        self.mark("f")
        self.assertEqual(self.nstate(c1), "read")
        git(self.wt, "checkout", "-q", "main")
        commit(self.wt, {"f": lines(**upstream_edit)}, "up", when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        git(self.wt, "rebase", "-q", "main", env=self.cdate())
        return gitx.head(self.wt)

    def test_case5a_rebase_far_from_hunks_stays_read(self):
        c1b = self._rebase({"l2": "two"})
        _, nodes = self.graph()
        self.assertEqual(node_state(nodes[c1b]["units"]), "read")
        self.assertIsNone(nodes[c1b]["units"][0]["via"])
        self.assertEqual(self.state("f"), "viewed")

    def test_case5b_rebase_next_to_hunk_is_read_by_alias(self):
        c1b = self._rebase({"l18": "eighteen"})
        _, nodes = self.graph()
        u = nodes[c1b]["units"][0]
        self.assertFalse(u["seen"])
        self.assertIsNotNone(u["via"])
        self.assertEqual(node_state(nodes[c1b]["units"]), "read")
        r = self.view()["f"]
        self.assertIsNotNone(r["pieces"][0]["via"])
        self.assertEqual(file_state(r), "viewed")

    def test_case6_same_commit_on_another_branch_is_read(self):
        c1 = self.c({"f": lines(l5="five")}, "c1")
        self.c({"g": lines(l5="five")}, "c2")
        self.mark("f")
        main = gitx.rev_parse(self.wt, "main")
        wt2 = self.wt + "-b2"
        git(self.wt, "worktree", "add", "-q", "-b", "b2", wt2, c1)
        self.addCleanup(shutil.rmtree, wt2, True)
        g2 = viewed.graph_payload(wt2)
        self.assertEqual(node_state(g2["nodes"][0]["units"]), "read")
        git(self.wt, "worktree", "add", "-q", "-b", "b3", wt2 + "3", main)
        self.addCleanup(shutil.rmtree, wt2 + "3", True)
        git(wt2 + "3", "cherry-pick", c1, env=self.cdate())
        g3 = viewed.graph_payload(wt2 + "3")
        self.assertNotEqual(g3["nodes"][0]["sha"], c1)
        self.assertEqual(node_state(g3["nodes"][0]["units"]), "read")

    def test_case7_new_commit_is_unread_and_file_partly(self):
        self.c({"f": lines(l5="five")})
        self.mark("f")
        c4 = self.c({"f": lines(l5="five", l30="thirty")})
        self.assertEqual(self.nstate(c4), "unread")
        self.assertEqual(self.state("f"), "partly")

    def test_case8_split_commits_are_not_changed(self):
        self.c({"f": lines(l5="five", l30="thirty")}, "c")
        c = gitx.head(self.wt)
        self.mark("f", "commits", c, c)
        git(self.wt, "reset", "-q", "--hard", "HEAD^")
        t = self.tick()  # c' and c'' in one second: one aid
        c1 = commit(self.wt, {"f": lines(l5="five")}, "c'", when=t)
        c2 = commit(self.wt, {"f": lines(l5="five", l30="thirty")}, "c''", when=t)
        self.mark("f", "commits", c1, c1)
        self.assertEqual(self.nstate(c1), "read")
        self.assertEqual(self.nstate(c2), "unread")  # c' 's key is a branch unit: no evidence

    def test_case9_range_mark_then_new_commit_is_partly(self):
        c1 = self.c({"f": lines(l5="five")})
        c2 = self.c({"f": lines(l5="five", l10="ten")})
        self.mark("f", "commits", c1, c2)
        self.assertEqual(self.nstate(c1), "read")
        self.assertEqual(self.nstate(c2), "read")
        self.c({"f": lines(l5="five", l10="ten", l30="thirty")})
        r = self.view()["f"]
        self.assertFalse(r["pieces"][0]["rb"])
        self.assertEqual(file_state(r), "partly")

    def test_view_without_pieces_uses_the_view_kind(self):
        # An octopus merge has no known units, so the head view has no
        # pieces: a mark there is of the view's own kind.
        self.c({"f": lines(l5="five")})
        for b in ("o1", "o2"):
            git(self.wt, "checkout", "-q", "-b", b, "main")
            commit(self.wt, {b: b + "\n"}, b, when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        git(self.wt, "merge", "-q", "--no-ff", "-m", "octopus", "o1", "o2", env=dated(self.tick()))
        self.c({"f": lines(l5="five", l9="nine")})
        r = self.view("head")["f"]
        self.assertIsNone(r["pieces"])
        self.mark("f", "head")
        self.assertEqual(self.state("f", "head"), "viewed")
        self.c({"f": lines(l5="five", l9="NINE")})
        r = self.view("head")["f"]
        self.assertTrue(r["rb"])
        self.assertEqual(file_state(r), "changed")

    def test_old_since_view_entries_still_read(self):
        # "since" (the removed "since" compare) is no longer a view a
        # mark may name, but a history line an older deck wrote with it reads.
        self.c({"f": lines(l5="five")})
        r = self.view("head")["f"]
        with self.assertRaises(server.ApiError):
            server.write_viewed(self.app, self.wt, {"mark": True, "client": "t", "view": {"mode": "since"},
                                                    "keys": self.keys(r, "f")})
        key = {"path": "f", "pid": r["pid"]}
        viewed.append(self.wt, "mark", [key], lambda k: {"view": "since", "branch": "feat"})
        rec = viewed.load(self.wt).keys[("f", r["pid"])]
        self.assertTrue(rec.on)
        self.assertIn(("since", "feat"), rec.views)
        self.assertIn(file_state(self.view("head")["f"]), ("unread", "partly", "viewed", "changed"))

    # -- renames and foreign commits --
    def test_rename_pieces(self):
        self.c({"a": "alpha\n" * 10}, "c0")
        c0 = gitx.head(self.wt)
        c1 = self.c({"a": None, "b": "alpha\n" * 10}, "rename a->b")
        c2 = self.c({"b": "alpha\n" * 9 + "beta\n"}, "edit b")
        c3 = self.c({"a": "new a\n"}, "new a")
        r = self.view("commits", c1, c3)
        self.assertEqual(self.units_of(r["b"]), [c2, c1])
        self.assertEqual(self.units_of(r["a"]), [c3])
        # an uncommitted rename after an edit
        git(self.wt, "reset", "-q", "--hard", c0)
        e1 = self.c({"a": "alpha\n" * 9 + "gamma\n"}, "edit a")
        os.rename(os.path.join(self.wt, "a"), os.path.join(self.wt, "b"))
        r = self.view("worktree")
        self.assertEqual(self.units_of(r["b"]), ["worktree", e1, c0])

    def test_net_deleted_file_pieces(self):
        c0 = self.c({"f": lines(l5="five")}, "edit f")
        c1 = self.c({"f": None, "h": lines(l5="five")}, "rename f->h")
        c2 = self.c({"h": "something else entirely\n"}, "rewrite h")
        r = self.view("head")
        self.assertEqual(r["f"]["pieces"] and self.units_of(r["f"]), [c1, c0])
        self.assertEqual(self.units_of(r["h"]), [c2, c1, c0])

    def _sync_merge(self, conflict):
        """feat: c1 edits f; main edits f (line 20 when conflict, else 5)
        and adds k; main merged into feat (M); c3 edits g."""
        c1 = self.c({"f": lines(l20="feat")}, "c1")
        git(self.wt, "checkout", "-q", "main")
        commit(self.wt, {"f": lines(**({"l20": "main"} if conflict else {"l5": "main"})), "k": "k\n"},
               "dev", when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        env = dated(self.tick())
        if conflict:
            with self.assertRaises(subprocess.CalledProcessError):
                git(self.wt, "merge", "-q", "main", env=env)
            write(self.wt, "f", lines(l20="RESOLVED"))
            git(self.wt, "add", "f")
            git(self.wt, "commit", "-q", "--no-edit", env=env)
        else:
            git(self.wt, "merge", "-q", "--no-ff", "-m", "sync", "main", env=env)
        m = gitx.head(self.wt)
        c3 = self.c({"g": lines(l2="two")}, "c3")
        return c1, m, c3

    def test_marks_in_a_sync_merge_view_read_the_merge(self):
        c1, m, c3 = self._sync_merge(conflict=True)
        r = self.view("commits", m, m)
        self.assertIsNone(r["f"]["pieces"])
        self.assertEqual([c["unit"] for c in r["f"]["covers"]], [m])  # its remerge unit
        self.assertIsNone(r["k"]["covers"])  # main's file: no branch unit
        self.assertEqual(self.nstate(m), "unread")
        self.mark("f", "commits", m, m)
        self.mark("k", "commits", m, m)
        self.assertEqual(self.state("f", "commits", m, m), "viewed")
        self.assertEqual(self.nstate(m), "read")
        self.assertEqual(self.nstate(c1), "unread")
        # a range across the merge covers every branch commit in it
        for p in ("f", "g", "k"):
            self.mark(p, "commits", c1, c3)
        for c in (c1, m, c3):
            self.assertEqual(self.nstate(c), "read")
        self.assertEqual(self.state("f"), "viewed")
        # an unmark there clears them too
        self.mark("f", "commits", c1, c3, on=False)
        self.assertEqual(self.nstate(m), "unread")
        self.assertEqual(self.nstate(c1), "unread")

    def test_a_range_mark_is_not_another_version_of_a_merge_view(self):
        c1, m, c3 = self._sync_merge(conflict=False)
        c2 = self.c({"f": lines(l5="main", l20="feat", l30="thirty")}, "c2")
        self.mark("f", "commits", c1, c1)
        self.mark("f", "commits", c3, c2)
        r = self.view("commits", m, m)["f"]
        self.assertIsNone(r["pieces"])
        self.assertFalse(r["rb"])
        self.assertEqual(file_state(r), "unread")
        self.assertEqual(self.nstate(m), "empty")

    def test_foreign_commits_drop_pieces(self):
        c1 = self.c({"f": lines(l5="five")})
        git(self.wt, "checkout", "-q", "main")
        commit(self.wt, {"x": "main moved\n"}, "dev", when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        git(self.wt, "merge", "-q", "--no-ff", "-m", "sync", "main", env=dated(self.tick()))
        m = gitx.head(self.wt)
        c3 = self.c({"f": lines(l5="five", l30="thirty")})
        self.assertIsNone(self.view("commits", m, m)["x"]["pieces"])
        self.assertIsNone(self.view("commits", c1, c3)["f"]["pieces"])
        head = self.view("head")
        self.assertEqual(self.units_of(head["f"]), [c3, c1])
        _, nodes = self.graph()
        self.assertEqual(nodes[m]["units"], [])  # a clean merge has no units
        self.assertEqual(node_state(nodes[m]["units"]), "empty")


if __name__ == "__main__":
    unittest.main()
