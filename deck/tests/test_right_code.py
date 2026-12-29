"""A comment stays on the code, the branch and the repo it was made for."""
import os
import shutil
import tempfile
import unittest
from unittest import mock

from deck import anchor, gitx, server, store
from deck.tests.test_gitx import git, make_repo, write

LINES = [f"line {i}" for i in range(1, 21)]


def text(lines):
    return "\n".join(lines) + "\n"


class StalePageTest(unittest.TestCase):
    """The page shows a snapshot; the file moves on before the comment is sent."""

    def setUp(self):
        self.wt = make_repo({"a.txt": text(LINES)})
        write(self.wt, "a.txt", text(LINES[:9] + ["changed"] + LINES[10:]))
        self.seen = gitx.snapshot(self.wt)

    def capture(self, start, end):
        return server.capture_for(self.wt, "a.txt", [start, end], "new", self.seen)

    def test_lines_that_moved_are_followed(self):
        write(self.wt, "a.txt", text(["new 1", "new 2"] + LINES[:9] + ["changed"] + LINES[10:]))
        a = self.capture(10, 10)
        self.assertEqual((a["snippet"], a["lines"]), (["changed"], [12, 12]))

    def test_lines_that_are_gone_keep_what_was_read(self):
        for now in (text(LINES[:9] + ["again"] + LINES[10:]), None):
            with self.subTest(now=now and "edited" or "deleted"):
                if now:
                    write(self.wt, "a.txt", now)
                else:
                    os.unlink(os.path.join(self.wt, "a.txt"))
                a = self.capture(10, 10)
                self.assertEqual((a["snippet"], a["side"], a["dirty"]), (["changed"], "new", True))
                self.assertNotEqual(anchor.resolve(self.wt, a, "worktree")["state"], "current")

    def test_unchanged_page(self):
        self.assertEqual(self.capture(10, 10)["snippet"], ["changed"])
        self.assertEqual(self.capture(3, 4)["snippet"], LINES[2:4])


class PathsAreNamesTest(unittest.TestCase):
    def test_brackets_are_not_a_pattern(self):
        wt = make_repo({"app/[id]/p.txt": text(LINES), "app/i/p.txt": text(LINES)})
        base = gitx.head(wt)
        write(wt, "app/i/p.txt", text(["x", "y"] + LINES))
        git(wt, "add", "-A")
        git(wt, "commit", "-qm", "other file")
        self.assertEqual(gitx.hunks(wt, base, "HEAD", "app/[id]/p.txt"), [])
        self.assertEqual(gitx.commits_touching(wt, base, "HEAD", "app/[id]/p.txt"), [])
        self.assertEqual(gitx.name_status(wt, base, "HEAD", ["app/[id]/p.txt"]), [])
        self.assertEqual(gitx.diff(wt, base, "HEAD", ["app/[id]/p.txt"]), "")
        write(wt, "app/[id]/p.txt", text(["x"] + LINES))
        self.assertEqual(gitx.hunks(wt, base, "worktree", "app/[id]/p.txt"), [(0, 0, 1, 1)])


class LinesTest(unittest.TestCase):
    def test_only_newlines_end_a_line(self):
        wt = make_repo({"a.txt": "one\n\x0ctwo\x0c\nthree\u2028still three\r\nfour\x85\n"})
        self.assertEqual(anchor.capture(wt, "a.txt", [3, 3])["snippet"], ["three\u2028still three"])
        self.assertEqual(anchor.capture(wt, "a.txt", [4, 4])["snippet"], ["four\x85"])
        with self.assertRaisesRegex(ValueError, "4 lines"):
            anchor.capture(wt, "a.txt", [5, 5])


class DeletedAfterMergeTest(unittest.TestCase):
    def test_a_deleted_line_of_a_commit_older_than_the_merge(self):
        wt = make_repo({"a.txt": text(LINES)})
        fork = gitx.head(wt)
        git(wt, "checkout", "-qb", "feat")
        write(wt, "a.txt", text(LINES[:4] + LINES[5:]))
        git(wt, "add", "-A")
        git(wt, "commit", "-qm", "drop a line")
        first = gitx.head(wt)
        git(wt, "checkout", "-q", "main")
        write(wt, "m.txt", "m\n")
        git(wt, "add", "-A")
        git(wt, "commit", "-qm", "on main")
        outside = gitx.head(wt)
        write(wt, "n.txt", "n\n")
        git(wt, "add", "-A")
        git(wt, "commit", "-qm", "more on main")
        git(wt, "checkout", "-q", "feat")
        git(wt, "merge", "-q", "--no-edit", "main")
        self.assertEqual(server.commits_view(wt, first)[2], fork)
        a = server.capture_for(wt, "a.txt", [5, 5], "old", first, fork)
        self.assertEqual((a["snippet"], a["side"]), (["line 5"], "old"))
        with self.assertRaisesRegex(server.ApiError, "is not on feat"):
            server.capture_for(wt, "a.txt", [5, 5], "old", first, outside)


class BranchKeyTest(unittest.TestCase):
    def test_every_branch_has_its_own(self):
        names = ["feat/x", "feat__x", "feat_/x", "feat/_x", "feat_x", "a___b", "a/b/c", "100%", "a%5Fb", "a%255Fb", "a_%5Fb", "_a_"]
        keys = [store.branch_key(n) for n in names]
        self.assertEqual(len(set(keys)), len(names), keys)
        self.assertEqual([store.key_branch(k) for k in keys], names)
        self.assertFalse([k for k in keys if "/" in k])
        self.assertEqual([store.branch_key(n) for n in ("feat/x", "feat_x", "100%")], ["feat__x", "feat_x", "100%"])

    def make(self, wt, body="hi"):
        return store.Store(wt).apply({"op": "create", "path": "a.txt", "lines": [1, 1], "body": body}, "user")

    def test_threads_saved_under_the_shared_name_move_once(self):
        wt = make_repo({"a.txt": "a\n"})
        git(wt, "checkout", "-qb", "feat__x")
        old = os.path.join(wt, "project/reviews/feat__x")
        with mock.patch.object(store, "branch_key", lambda b: b.replace("/", "__")):
            self.make(wt)
        self.assertTrue(os.path.isdir(old))
        self.assertEqual(len(store.Store(wt).list()), 1)
        self.assertFalse(os.path.exists(old))
        git(wt, "checkout", "-qb", "feat/x")
        self.assertEqual(store.Store(wt).list(), [])

    def test_shared_threads_stay_when_both_branches_exist(self):
        wt = make_repo({"a.txt": "a\n"})
        git(wt, "checkout", "-qb", "feat/x")
        self.make(wt)
        git(wt, "checkout", "-qb", "feat__x")
        st = store.Store(wt)
        self.assertEqual(st.list(), [])
        self.assertEqual([r["branch"] for r in st.other_reviews()], ["feat/x"])


class BackupTest(unittest.TestCase):
    """Two repos in folders of the same name, on the same branch."""

    def setUp(self):
        p = mock.patch.dict(os.environ, {"DECK_ARCHIVE_DIR": tempfile.mkdtemp()})
        p.start()
        self.addCleanup(p.stop)
        self.repos = []
        for n in (1, 2):
            d = os.path.join(tempfile.mkdtemp(), "app")
            shutil.move(make_repo({"a.txt": f"repo {n}\n"}), d)
            self.repos.append(d)

    def test_each_restores_its_own(self):
        one, two = map(store.Store, self.repos)
        op = {"op": "create", "path": "a.txt", "lines": [1, 1]}
        one.apply({**op, "body": "for one"}, "user")
        self.assertEqual(two.restore(), [])
        two.apply({**op, "body": "for two"}, "user")
        shutil.rmtree(one.dir)
        self.assertEqual(one.restore(), ["T-001"])
        self.assertEqual(one.get("T-001")["comments"][0]["body"], "for one")

    def test_an_older_backup_restores_only_into_its_repo(self):
        one, two = map(store.Store, self.repos)
        a = anchor.capture(one.wt, "a.txt", [1, 1])
        one.apply({"op": "create", "anchor": a, "body": "for one"}, "user")
        old = os.path.join(store.archive_root(), "app", one.key)
        shutil.rmtree(old, ignore_errors=True)
        shutil.copytree(one.archive_dir, old)
        shutil.rmtree(one.archive_dir)
        shutil.rmtree(one.dir)
        self.assertTrue(one.has_archive())
        self.assertFalse(two.has_archive())
        self.assertEqual(two.restore(), [])
        self.assertEqual(one.restore(), ["T-001"])


class SignedLogTest(unittest.TestCase):
    def test_the_users_log_settings_stay_out(self):
        wt = make_repo({"a.txt": "a\n"})
        git(wt, "config", "log.showSignature", "true")
        self.assertEqual(gitx.run(wt, ["config", "log.showSignature"]).strip(), "false")


if __name__ == "__main__":
    unittest.main()
