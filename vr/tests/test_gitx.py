import atexit
import hashlib
import shutil
import os
import subprocess
import tempfile
import unittest

from vr import gitx

ENV = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t",
       "GIT_COMMITTER_EMAIL": "t@t", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}


def git(wt, *args):
    e = dict(os.environ, **ENV)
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
    d = tempfile.mkdtemp(prefix="vr-test-")
    _TEMPS.append(d)
    git(d, "init", "-q", "-b", branch)
    for p, t in (files or {}).items():
        write(d, p, t)
    if files:
        git(d, "add", "-A")
        git(d, "commit", "-q", "-m", "init")
    return d


def commit(wt, files, msg="c"):
    for p, t in files.items():
        if t is None:
            os.unlink(os.path.join(wt, p))
        else:
            write(wt, p, t)
    git(wt, "add", "-A")
    git(wt, "commit", "-q", "--allow-empty", "-m", msg)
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
        os.environ.pop("VR_BASE", None)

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

    def test_merge_base_with_base_ref_and_fallback(self):
        root = gitx.head(self.wt)
        git(self.wt, "branch", "develop")
        git(self.wt, "checkout", "-q", "-b", "feat/x")
        c2 = commit(self.wt, {"a.txt": "one\ntwo\nthree\n"})
        self.assertEqual(gitx.merge_base(self.wt, "develop"), root)
        os.environ["VR_BASE"] = "develop"
        try:
            self.assertEqual(gitx.base_ref(), "develop")
            self.assertEqual(gitx.merge_base(self.wt), root)
        finally:
            del os.environ["VR_BASE"]
        # ed/develop doesn't exist here: falls back to the root commit.
        self.assertEqual(gitx.merge_base(self.wt), root)
        log = gitx.log(self.wt, root)
        self.assertEqual([c["sha"] for c in log], [c2])
        self.assertEqual(log[0]["subject"], "c")
        self.assertEqual(gitx.current_branch(self.wt), "feat/x")

    def test_list_worktrees_and_layout(self):
        other = tempfile.mkdtemp(prefix="vr-wt-")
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
