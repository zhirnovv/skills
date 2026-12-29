import atexit
import hashlib
import os
import shutil
import subprocess
import tempfile
import unittest

from deck import gitx

ENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
       "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}


def git(wt, *args, env=None):
    e = dict(os.environ, **ENV)
    e.update(env or {})
    return subprocess.run(["git", *args], cwd=wt, env=e, check=True,
                          capture_output=True, text=True).stdout


def write(wt, path, text):
    full = os.path.join(wt, path)
    os.makedirs(os.path.dirname(full), exist_ok=True)
    with open(full, "w") as f:
        f.write(text)


_TEMPS = []
atexit.register(lambda: [shutil.rmtree(d, ignore_errors=True) for d in _TEMPS])


def make_repo(files=None, branch="main"):
    d = tempfile.mkdtemp(prefix="deck-test-")
    _TEMPS.append(d)
    git(d, "init", "-q", "-b", branch)
    for p, t in (files or {}).items():
        write(d, p, t)
    if files:
        git(d, "add", "-A")
        git(d, "commit", "-q", "-m", "init")
    return d


def dated(when):
    """Env pinning a commit's author and committer date (when: epoch seconds)."""
    if when is None:
        return {}
    d = f"@{int(when)} +0000"
    return {"GIT_AUTHOR_DATE": d, "GIT_COMMITTER_DATE": d}


def commit(wt, files, msg="c", when=None):
    for p, t in files.items():
        if t is None:
            os.unlink(os.path.join(wt, p))
        else:
            write(wt, p, t)
    git(wt, "add", "-A")
    git(wt, "commit", "-q", "--allow-empty", "-m", msg, env=dated(when))
    return git(wt, "rev-parse", "HEAD").strip()


for _k, _v in ENV.items():  # gitx.run inherits os.environ
    os.environ.setdefault(_k, _v)


def index_fingerprint(wt):
    p = os.path.join(wt, ".git", "index")
    with open(p, "rb") as f:
        data = f.read()
    return hashlib.sha256(data).hexdigest(), os.stat(p).st_mtime_ns


class GitxTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"a.txt": "one\ntwo\n", "dir/b.txt": "bee\n"})
        os.environ.pop("DECK_BASE", None)

    def test_snapshot_leaves_real_index_untouched(self):
        write(self.wt, "a.txt", "one\nTWO\n")         # unstaged edit
        write(self.wt, "staged.txt", "s\n")
        git(self.wt, "add", "staged.txt")               # staged add
        write(self.wt, "new.txt", "untracked\n")        # untracked
        write(self.wt, ".gitignore", "ignored.txt\n")
        write(self.wt, "ignored.txt", "nope\n")
        cached = git(self.wt, "diff", "--cached", "--name-status")
        status = git(self.wt, "status", "--porcelain")  # may refresh the index itself
        before = index_fingerprint(self.wt)
        tree = gitx.snapshot(self.wt)
        self.assertEqual(index_fingerprint(self.wt), before)  # bytes and mtime
        self.assertEqual(git(self.wt, "diff", "--cached", "--name-status"), cached)
        self.assertEqual(git(self.wt, "status", "--porcelain"), status)
        self.assertEqual(gitx.show_file(self.wt, tree, "a.txt"), "one\nTWO\n")
        self.assertEqual(gitx.show_file(self.wt, tree, "new.txt"), "untracked\n")
        self.assertEqual(gitx.show_file(self.wt, tree, "staged.txt"), "s\n")
        self.assertIsNone(gitx.show_file(self.wt, tree, "ignored.txt"))

    def test_snapshot_from_subdir_and_deleted_file(self):
        os.unlink(os.path.join(self.wt, "a.txt"))
        tree = gitx.snapshot(os.path.join(self.wt, "dir"))
        self.assertIsNone(gitx.show_file(self.wt, tree, "a.txt"))
        self.assertEqual(gitx.show_file(self.wt, tree, "dir/b.txt"), "bee\n")

    def test_diff_worktree_includes_untracked_and_renames(self):
        base = gitx.head(self.wt)
        git(self.wt, "mv", "dir/b.txt", "dir/c.txt")
        git(self.wt, "commit", "-q", "-m", "mv")
        write(self.wt, "new.txt", "fresh\n")
        d = gitx.diff(self.wt, base, gitx.WORKTREE)
        self.assertIn("+++ b/new.txt", d)
        self.assertIn("rename from dir/b.txt", d)
        ns = gitx.name_status(self.wt, base, "worktree")
        self.assertIn({"status": "R", "path": "dir/c.txt", "old_path": "dir/b.txt", "score": 100}, ns)
        self.assertIn({"status": "A", "path": "new.txt", "old_path": None, "score": None}, ns)

    def test_base_ref_detects_the_default_branch(self):
        gitx._base_cache.clear()
        self.assertIsNone(os.environ.get("DECK_BASE"))
        cur = gitx.current_branch(self.wt)
        git(self.wt, "branch", "-m", cur, "trunk")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "main")      # nothing found: 'main'
        self.assertFalse(gitx.base_found(self.wt))
        git(self.wt, "branch", "master")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "master")
        git(self.wt, "branch", "main")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "main")      # main before master
        # Remotes: the first listed when there is no origin.
        git(self.wt, "remote", "add", "zed", "/nonexistent")
        git(self.wt, "remote", "add", "ed", "/nonexistent")
        self.assertEqual(gitx.base_remote(self.wt), "ed")
        git(self.wt, "update-ref", "refs/remotes/ed/master", "HEAD")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "ed/master")     # remote before local
        git(self.wt, "update-ref", "refs/remotes/ed/develop", "HEAD")
        git(self.wt, "symbolic-ref", "refs/remotes/ed/HEAD", "refs/remotes/ed/develop")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "ed/develop")    # its HEAD first
        git(self.wt, "remote", "add", "origin", "/nonexistent")
        self.assertEqual(gitx.base_remote(self.wt), "origin")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "main")          # origin has nothing: local main
        git(self.wt, "update-ref", "refs/remotes/origin/trunk", "HEAD")
        git(self.wt, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
        gitx._base_cache.clear()
        self.assertEqual(gitx.base_ref(self.wt), "origin/trunk")  # origin wins
        self.assertTrue(gitx.base_found(self.wt))
        os.environ["DECK_BASE"] = "trunk"
        try:
            self.assertEqual(gitx.base_ref(self.wt), "trunk")     # $DECK_BASE wins
        finally:
            del os.environ["DECK_BASE"]

    def test_main_worktree(self):
        sub = os.path.join(self.wt, "dir")
        self.assertEqual(gitx.main_worktree(sub), os.path.realpath(self.wt))
        other = self.wt + "-linked"
        git(self.wt, "worktree", "add", "-q", "-b", "side", other)
        self.assertEqual(gitx.main_worktree(other), os.path.realpath(self.wt))

    def test_merge_base_with_base_ref_and_fallback(self):
        root = gitx.head(self.wt)
        git(self.wt, "branch", "develop")
        git(self.wt, "checkout", "-q", "-b", "feat/x")
        c2 = commit(self.wt, {"a.txt": "one\ntwo\nthree\n"})
        self.assertEqual(gitx.merge_base(self.wt, "develop"), root)
        os.environ["DECK_BASE"] = "develop"
        try:
            self.assertEqual(gitx.base_ref(), "develop")
            self.assertEqual(gitx.merge_base(self.wt), root)
        finally:
            del os.environ["DECK_BASE"]
        self.assertEqual(gitx.merge_base(self.wt, "nope"), root)  # unknown base: the root commit
        log = gitx.log(self.wt, root)
        self.assertEqual([c["sha"] for c in log], [c2])
        self.assertEqual(log[0]["subject"], "c")
        self.assertEqual(gitx.current_branch(self.wt), "feat/x")

    def test_list_worktrees_and_layout(self):
        other = tempfile.mkdtemp(prefix="deck-wt-")
        _TEMPS.append(other)
        os.rmdir(other)
        git(self.wt, "worktree", "add", "-q", "-b", "side", other)
        wts = gitx.list_worktrees(self.wt)
        self.assertEqual(len(wts), 2)
        self.assertEqual(wts[1]["branch"], "side")
        self.assertEqual(os.path.realpath(wts[1]["path"]), os.path.realpath(other))
        self.assertEqual(gitx.git_common_dir(other), gitx.git_common_dir(self.wt))
        self.assertNotEqual(gitx.git_path(other, "index"), gitx.git_path(self.wt, "index"))
        git(other, "checkout", "-q", "--detach")
        self.assertIsNone(gitx.current_branch(other))
        self.assertTrue([w for w in gitx.list_worktrees(self.wt) if w["detached"]])

    def test_hunks_and_file_differs(self):
        a = gitx.head(self.wt)
        b = commit(self.wt, {"a.txt": "zero\none\ntwo\n"})
        self.assertEqual(gitx.hunks(self.wt, a, b, "a.txt"), [(0, 0, 1, 1)])
        self.assertFalse(gitx.file_differs(self.wt, b, "a.txt"))
        write(self.wt, "a.txt", "x\n")
        self.assertTrue(gitx.file_differs(self.wt, b, "a.txt"))
        self.assertTrue(gitx.file_differs(self.wt, b, "nope.txt") is False)  # both missing

    def test_line_counts(self):
        c = commit(self.wt, {"no-eol.txt": "a\nb", "empty.txt": "", "sp ace.txt": "x\n" * 5})
        got = gitx.line_counts(self.wt, c, ["a.txt", "no-eol.txt", "empty.txt", "sp ace.txt",
                                            "missing.txt", "dir/b.txt"])
        self.assertEqual(got, {"a.txt": 2, "no-eol.txt": 2, "empty.txt": 0, "sp ace.txt": 5,
                               "dir/b.txt": 1})
        write(self.wt, "a.txt", "1\n2\n3\n")  # the worktree pseudo-rev reads a snapshot
        self.assertEqual(gitx.line_counts(self.wt, gitx.WORKTREE, ["a.txt"]), {"a.txt": 3})
        self.assertEqual(gitx.line_counts(self.wt, c, []), {})


if __name__ == "__main__":
    unittest.main()


class ChangeIdTest(unittest.TestCase):
    """Per-file change identity: patch_ids, commit_units, graph, refs."""

    def setUp(self):
        gitx.clear_caches()
        self.wt = make_repo({"a.txt": "".join(f"line {i}\n" for i in range(1, 41)), "x.txt": "x\n"})
        self.t = 1_700_000_000

    def tick(self):
        self.t += 10
        return self.t

    def ids(self, rows):
        return [(u["path"], u["pid"]) for u in rows]

    def test_graph_topology_with_merge(self):
        base = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "feat")
        c1 = commit(self.wt, {"f1": "1\n"}, "c1", when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "side")
        s1 = commit(self.wt, {"s1": "s\n"}, "s1", when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        c2 = commit(self.wt, {"f2": "2\n"}, "c2", when=self.tick())
        git(self.wt, "merge", "-q", "--no-ff", "-m", "M", "side", env=dated(self.tick()))
        m = gitx.head(self.wt)
        git(self.wt, "tag", "-a", "-m", "t", "v1", c1)
        nodes, truncated, hidden = gitx.graph(self.wt, base)
        self.assertFalse(truncated)
        self.assertEqual(hidden, 0)
        self.assertEqual(nodes[0]["sha"], m)
        self.assertEqual(nodes[0]["parents"], [c2, s1])
        self.assertTrue(nodes[0]["merge"])
        self.assertEqual({n["sha"] for n in nodes}, {m, c1, c2, s1})
        self.assertEqual(nodes[-1]["sha"], c1)  # topo: every parent after its children
        self.assertEqual(len(nodes[0]["aid"]), 16)
        refs = gitx.refs(self.wt)
        self.assertIn({"name": "side", "kind": "branch"}, refs[s1])
        self.assertIn({"name": "v1", "kind": "tag"}, refs[c1])  # annotated: peeled
        self.assertIn({"name": "feat", "kind": "branch"}, refs[m])
        root = gitx.graph(self.wt, None)[0]
        self.assertEqual(root[-1]["sha"], base)

    def test_graph_limit_truncates(self):
        base = gitx.head(self.wt)
        for i in range(5):
            commit(self.wt, {"x.txt": f"{i}\n"}, f"c{i}", when=self.tick())
        nodes, truncated, hidden = gitx.graph(self.wt, base, limit=3)
        self.assertEqual(len(nodes), 3)
        self.assertTrue(truncated)
        self.assertEqual(hidden, 2)

    def test_graph_body(self):
        base = gitx.head(self.wt)
        commit(self.wt, {"x.txt": "1\n"}, "Subject one\n\nBody line 1\n\nBody \x1f para 2\n\n", when=self.tick())
        commit(self.wt, {"x.txt": "2\n"}, "only a subject", when=self.tick())
        nodes = gitx.graph(self.wt, base)[0]
        self.assertEqual([n["subject"] for n in nodes], ["only a subject", "Subject one"])
        self.assertEqual(nodes[0]["body"], "")
        self.assertEqual(nodes[1]["body"], "Body line 1\n\nBody \x1f para 2")
        self.assertEqual(len(nodes[1]["parents"]), 1)

    def test_patch_ids_equal_for_cherry_pick_with_shifted_lines(self):
        main = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "a")
        c = commit(self.wt, {"a.txt": "".join(f"line {i}\n" for i in range(1, 41)).replace(
            "line 30\n", "line THIRTY\n")}, "c", when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "b", main)
        commit(self.wt, {"a.txt": "new top\n" * 5 + "".join(f"line {i}\n" for i in range(1, 41))},
               "shift", when=self.tick())
        git(self.wt, "cherry-pick", c)
        cp = gitx.head(self.wt)
        u = gitx.commit_units(self.wt, [c, cp])
        self.assertEqual(self.ids(u[c]["files"]), self.ids(u[cp]["files"]))
        self.assertEqual(u[c]["aid"], u[cp]["aid"])  # cherry-pick keeps the author
        self.assertEqual(self.ids(gitx.patch_ids(self.wt, cp + "^", cp)), self.ids(u[c]["files"]))

    def test_patch_ids_differ_on_change_and_whitespace(self):
        main = gitx.head(self.wt)
        a = commit(self.wt, {"x.txt": "y\n"}, when=self.tick())
        git(self.wt, "reset", "-q", "--hard", main)
        b = commit(self.wt, {"x.txt": "z\n"}, when=self.tick())
        git(self.wt, "reset", "-q", "--hard", main)
        w = commit(self.wt, {"x.txt": "y \n"}, when=self.tick())
        u = gitx.commit_units(self.wt, [a, b, w])
        pids = {u[c]["files"][0]["pid"] for c in (a, b, w)}
        cores = {u[c]["files"][0]["core"] for c in (a, b, w)}
        self.assertEqual(len(pids), 3)
        self.assertEqual(len(cores), 3)

    def test_patch_ids_special_files(self):
        os.symlink("x.txt", os.path.join(self.wt, "link"))
        write(self.wt, "run.sh", "echo\n")
        write(self.wt, "tl", "plain\n")
        write(self.wt, "mv-me", "moving\n")
        commit(self.wt, {"go.sum": "h1\n", "gone": "bye\n"}, when=self.tick())
        base = gitx.head(self.wt)
        with open(os.path.join(self.wt, "bin"), "wb") as f:
            f.write(b"\0\1\2binary")
        write(self.wt, "empty", "")
        os.chmod(os.path.join(self.wt, "run.sh"), 0o755)
        os.rename(os.path.join(self.wt, "mv-me"), os.path.join(self.wt, "moved"))
        os.unlink(os.path.join(self.wt, "tl"))
        os.symlink("x.txt", os.path.join(self.wt, "tl"))  # type change
        c = commit(self.wt, {"go.sum": "h2\n", "gone": None}, when=self.tick())
        units = {u["path"]: u for u in gitx.commit_units(self.wt, [c])[c]["files"]}
        self.assertEqual(set(units), {"bin", "empty", "run.sh", "moved", "tl", "go.sum", "gone"})
        self.assertEqual(units["moved"]["oldPath"], "mv-me")
        self.assertTrue(units["go.sum"]["pid"].startswith("b:"))
        pids = [u["pid"] for u in units.values()]
        self.assertEqual(len(set(pids)), len(pids))
        for p in ("bin", "empty", "run.sh", "moved", "go.sum"):
            self.assertIsNone(units[p]["core"], p)
        self.assertIsNotNone(units["gone"]["core"])
        for p in ("bin", "empty", "run.sh", "moved", "tl", "gone"):
            self.assertRegex(units[p]["pid"], r"^[0-9a-f]{40}$", p)
        gitx.clear_caches()
        again = {u["path"]: u["pid"] for u in gitx.patch_ids(self.wt, base, c)}
        self.assertEqual(again, {p: u["pid"] for p, u in units.items()})

    def test_commit_units_match_single_view(self):
        from deck import server
        main = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "feat")
        shas = [commit(self.wt, {"a.txt": "top\n" + "".join(f"line {i}\n" for i in range(1, 41)),
                                 "pnpm-lock.yaml": "l1\n"}, when=self.tick()),
                commit(self.wt, {"x.txt": None, "y.txt": "x\n", "d/n.txt": "new\n"}, when=self.tick()),
                commit(self.wt, {"a.txt": "rewritten\n"}, when=self.tick())]
        units = gitx.commit_units(self.wt, [main] + shas)
        self.assertEqual({u["path"] for u in units[main]["files"]}, {"a.txt", "x.txt"})  # root
        for c in [main] + shas:
            parent = server._commit_parent(self.wt, c)
            d = server.build_diff(self.wt, parent, c)
            want = [(u["path"], u["pid"], u["core"]) for u in units[c]["files"]]
            self.assertEqual([(f["path"], f["pid"], f["core"]) for f in d["files"]], want)
            gitx.clear_caches()
            self.assertEqual([(u["path"], u["pid"], u["core"])
                              for u in gitx.patch_ids(self.wt, parent, c)], want)

    def test_commit_units_merge_remerge(self):
        main = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "o1")
        o1 = commit(self.wt, {"o1": "1\n"}, when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "o2", main)
        o2 = commit(self.wt, {"o2": "2\n"}, when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "o3", main)
        commit(self.wt, {"o3": "3\n"}, when=self.tick())
        git(self.wt, "merge", "-q", "--no-ff", "-m", "clean", "o1", env=dated(self.tick()))
        clean = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "oc", main)
        commit(self.wt, {"oc": "c\n"}, when=self.tick())
        git(self.wt, "merge", "-q", "--no-ff", "-m", "oct", "o1", "o2", env=dated(self.tick()))
        octo = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "c1", main)
        commit(self.wt, {"x.txt": "one\n"}, when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "c2", main)
        commit(self.wt, {"x.txt": "two\n"}, when=self.tick())
        subprocess.run(["git", "merge", "-q", "c1"], cwd=self.wt, env=dict(os.environ, **ENV),
                       capture_output=True)
        write(self.wt, "x.txt", "both\n")
        git(self.wt, "add", "x.txt")
        git(self.wt, "commit", "-q", "-m", "resolved", env=dated(self.tick()))
        conflicted = gitx.head(self.wt)
        u = gitx.commit_units(self.wt, [clean, octo, conflicted])
        self.assertEqual(u[clean]["files"], [])
        self.assertTrue(u[clean]["merge"])
        self.assertIsNone(u[octo]["files"])
        self.assertEqual([f["path"] for f in u[conflicted]["files"]], ["x.txt"], git(self.wt, "log", "--graph", "--oneline", "--all"))
        self.assertRegex(u[conflicted]["files"][0]["pid"], r"^[0-9a-f]{40}$")
        del o1, o2

    def test_ids_ignore_abbrev_length(self):
        from deck import server
        main = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "feat")
        with open(os.path.join(self.wt, "logo.png"), "wb") as f:
            f.write(b"\x00\x01png")
        c = commit(self.wt, {}, "bin", when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "c1", main)
        commit(self.wt, {"x.txt": "one\n"}, when=self.tick())
        git(self.wt, "checkout", "-q", "-b", "c2", main)
        commit(self.wt, {"x.txt": "two\n"}, when=self.tick())
        subprocess.run(["git", "merge", "-q", "c1"], cwd=self.wt, env=dict(os.environ, **ENV),
                       capture_output=True)
        write(self.wt, "x.txt", "both\n")
        git(self.wt, "add", "x.txt")
        git(self.wt, "commit", "-q", "-m", "resolved", env=dated(self.tick()))
        m = gitx.head(self.wt)

        def ids():
            gitx.clear_caches()
            u = gitx.commit_units(self.wt, [c, m])
            d = server.build_diff(self.wt, main, c)
            return ([(x["pid"], x["core"]) for x in u[c]["files"] + u[m]["files"]],
                    [f["pid"] for f in d["files"]])
        before = ids()
        self.assertEqual(before[1], [before[0][0][0]])  # the shown diff's own id is the unit's
        for n in ("12", "20"):
            git(self.wt, "config", "core.abbrev", n)
            self.assertEqual(ids(), before)

    def test_ids_ignore_worktree_attributes(self):
        from deck import server
        main = gitx.head(self.wt)
        git(self.wt, "checkout", "-q", "-b", "feat")
        c = commit(self.wt, {"new.txt": "n\n", "a.txt": "changed\n"}, when=self.tick())
        want = [(u["path"], u["pid"]) for u in gitx.commit_units(self.wt, [c])[c]["files"]]
        wt2 = self.wt + "-attrs"
        git(self.wt, "worktree", "add", "-q", "--detach", wt2, c)
        self.addCleanup(shutil.rmtree, wt2, True)
        write(wt2, ".gitattributes", "*.txt -diff\n")
        gitx.clear_caches()
        self.assertEqual([(u["path"], u["pid"]) for u in gitx.commit_units(wt2, [c])[c]["files"]], want)
        self.assertEqual([(u["path"], u["pid"]) for u in gitx.patch_ids(wt2, main, c)], want)
        gitx.clear_caches()
        d = server.build_diff(wt2, main, c)
        self.assertIn("Binary files", d["patch"])  # the shown patch keeps the worktree's attributes
        self.assertEqual([(f["path"], f["pid"]) for f in d["files"]], want)

    def test_non_utf8_changes_get_their_own_ids(self):
        from deck import server
        git(self.wt, "checkout", "-q", "-b", "feat")
        cs = []
        for ch in (b"\xe9", b"\xe8", b"\xe9", b"\xea"):
            with open(os.path.join(self.wt, "lat.txt"), "wb") as f:
                f.write(b"caf" + ch + b"\n")
            cs.append(commit(self.wt, {}, "lat", when=self.tick()))
        u = gitx.commit_units(self.wt, cs[1:])
        pids = [u[c]["files"][0]["pid"] for c in cs[1:]]
        cores = [u[c]["files"][0]["core"] for c in cs[1:]]
        self.assertEqual(len(set(pids)), 3)
        self.assertEqual(len(set(cores)), 3)
        want = subprocess.run(["git", "show", cs[1]], cwd=self.wt, capture_output=True).stdout
        pid = subprocess.run(["git", "patch-id", "--verbatim"], cwd=self.wt, input=want,
                             capture_output=True).stdout.split()[0].decode()
        self.assertEqual(pids[0], pid)
        d = server.build_diff(self.wt, cs[0], cs[1])
        self.assertEqual(d["files"][0]["pid"], pids[0])
        self.assertIn("caf\ufffd", d["patch"])  # shown with replacement characters

    def test_lockfile_renamed_away_shows_as_a_rename(self):
        from deck import server
        lock = "".join(f"mod{i} v1\n" for i in range(50))
        main = commit(self.wt, {"sub/go.sum": lock}, when=self.tick())
        git(self.wt, "mv", "sub/go.sum", "sub/other.sum")
        c = commit(self.wt, {}, "mv", when=self.tick())
        d = server.build_diff(self.wt, main, c)
        f, = d["files"]
        self.assertEqual((f["status"], f["path"], f["oldPath"]), ("renamed", "sub/other.sum", "sub/go.sum"))
        self.assertIn("rename from sub/go.sum", d["patch"])
        self.assertNotIn("+mod1 v1", d["patch"])
        unit, = gitx.commit_units(self.wt, [c])[c]["files"]
        self.assertEqual(f["pid"], unit["pid"])

    def test_common_dir_cache_survives_expected_failures(self):
        calls = []
        real = subprocess.run

        def spy(args, **kw):
            calls.append(args)
            return real(args, **kw)
        gitx.git_common_dir(self.wt)
        subprocess.run = spy
        try:
            for _ in range(2):
                with self.assertRaises(gitx.GitError):
                    gitx.run(self.wt, ["merge-base", "no/such-ref", "HEAD"])
                gitx.git_common_dir(self.wt)
        finally:
            subprocess.run = real
        self.assertFalse([a for a in calls if "--git-common-dir" in a])

    def test_pid_ignores_user_diff_config(self):
        git(self.wt, "checkout", "-q", "-b", "feat")
        write(self.wt, "sub/s.txt", "s\n")
        shas = [commit(self.wt, {"a.txt": "".join(f"line {i}\n" for i in range(1, 41)).replace(
            "line 10\n", "ten\n").replace("line 14\n", "fourteen\n"), "sub/s.txt": "t\n"},
            when=self.tick()),
            commit(self.wt, {"b.txt": "b\n", "a.txt": "short\n"}, when=self.tick())]
        root = gitx.run(self.wt, ["rev-list", "--max-parents=0", "HEAD"]).strip()
        allc = [root] + shas
        before = {c: self.ids(gitx.commit_units(self.wt, [c])[c]["files"]) for c in allc}
        view = self.ids(gitx.patch_ids(self.wt, root, shas[-1]))
        write(self.wt, ".git/order", "b.txt\nsub/*\n")
        write(self.wt, ".git/info/attributes", "*.txt diff=up\n")
        for k, v in (("diff.algorithm", "histogram"), ("diff.interHunkContext", "10"),
                     ("diff.up.textconv", "tr a-z A-Z <"), ("diff.relative", "true"),
                     ("diff.orderFile", ".git/order"), ("diff.submodule", "log"),
                     ("log.showRoot", "false"), ("diff.noprefix", "true"),
                     ("diff.renames", "false"), ("diff.context", "1")):
            git(self.wt, "config", k, v)
        gitx.clear_caches()
        sub = os.path.join(self.wt, "sub")
        after = {c: self.ids(gitx.commit_units(sub, [c])[c]["files"]) for c in allc}
        self.assertEqual(after, before)
        self.assertEqual(self.ids(gitx.patch_ids(sub, root, shas[-1])), view)

    def test_commit_units_pairs_by_sha(self):
        a = commit(self.wt, {"x.txt": "1\n"}, when=self.tick())
        lock = commit(self.wt, {"go.sum": "only\n"}, when=self.tick())
        b = commit(self.wt, {"x.txt": "2\n"}, when=self.tick())
        c = commit(self.wt, {"x.txt": "3\n", "go.sum": "again\n"}, when=self.tick())
        u = gitx.commit_units(self.wt, [a, lock, b, c])
        for sha in (a, lock, b, c):
            gitx.clear_caches()
            one = gitx.commit_units(self.wt, [sha])[sha]
            self.assertEqual(self.ids(u[sha]["files"]), self.ids(one["files"]))
            parent = gitx.rev_parse(self.wt, sha + "^")
            self.assertEqual(self.ids(u[sha]["files"]), self.ids(gitx.patch_ids(self.wt, parent, sha)))
        self.assertTrue(u[lock]["files"][0]["pid"].startswith("b:"))
        self.assertNotEqual(u[a]["files"][0]["pid"], u[b]["files"][0]["pid"])

    def test_rebase_next_to_hunk_keeps_core(self):
        main = gitx.head(self.wt)
        lines = [f"line {i}\n" for i in range(1, 41)]
        git(self.wt, "checkout", "-q", "-b", "feat")
        mine = list(lines)
        mine[19] = "line twenty\n"
        c1 = commit(self.wt, {"a.txt": "".join(mine)}, when=self.tick())
        git(self.wt, "checkout", "-q", "main")
        up = list(lines)
        up[17] = "line eighteen\n"
        commit(self.wt, {"a.txt": "".join(up)}, when=self.tick())
        git(self.wt, "checkout", "-q", "feat")
        git(self.wt, "rebase", "-q", "main")
        c1b = gitx.head(self.wt)
        u = gitx.commit_units(self.wt, [c1, c1b])
        f1, f2 = u[c1]["files"][0], u[c1b]["files"][0]
        self.assertNotEqual(f1["pid"], f2["pid"])
        self.assertEqual(f1["core"], f2["core"])
        self.assertEqual(u[c1]["aid"], u[c1b]["aid"])
        del main

    def test_big_blob_uses_blob_pair_everywhere(self):
        from deck import server
        big = "".join(f"row {i:07d} of a big file\n" for i in range(60000))  # ~1.5 MiB
        commit(self.wt, {"big.dat": big}, when=self.tick())
        c = commit(self.wt, {"big.dat": big.replace("row 0000010", "ROW"), "x.txt": "y\n"},
                   when=self.tick())
        parent = gitx.rev_parse(self.wt, c + "^")
        u = {f["path"]: f["pid"] for f in gitx.commit_units(self.wt, [c])[c]["files"]}
        self.assertTrue(u["big.dat"].startswith("b:"))
        self.assertFalse(u["x.txt"].startswith("b:"))
        gitx.clear_caches()
        self.assertEqual({f["path"]: f["pid"] for f in gitx.patch_ids(self.wt, parent, c)}, u)
        d = server.build_diff(self.wt, parent, c)
        self.assertEqual({f["path"]: f["pid"] for f in d["files"]}, u)
        calls = []
        real = gitx.run

        def spy(wt, args, **kw):
            out = real(wt, args, **kw)
            if "-p" in args:
                calls.append(out)
            return out
        gitx.clear_caches()
        from unittest import mock
        with mock.patch.object(gitx, "run", spy):
            gitx.commit_units(self.wt, [c])
        self.assertTrue(calls)
        self.assertFalse(any("big.dat" in out for out in calls))
