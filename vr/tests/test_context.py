import unittest
from pathlib import Path

from vr import gitx, store
from vr.context import context
from vr.tests.test_gitx import commit, git, make_repo, write


class ContextTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"src": "old"})
        self.path = Path(self.wt, "project/CONTEXT.md")

    def test_optional_and_idempotent(self):
        self.assertEqual(context(self.wt), "")
        self.assertFalse(self.path.parent.exists())
        write(self.wt, "src", "new")
        git(self.wt, "add", "src")
        index = git(self.wt, "write-tree")
        context(self.wt, init=True)
        self.path.write_text("Keep checkout fast.\n")
        exclude = Path(self.wt, ".git/info/exclude")
        before = exclude.read_text()
        self.assertEqual(context(self.wt, init=True), "Keep checkout fast.\n")
        self.assertEqual(before, exclude.read_text())
        self.assertEqual(index, git(self.wt, "write-tree"))
        write(self.wt, "project/materials/raw", "raw")
        write(self.wt, "project/unrelated", "public")
        self.assertEqual(git(self.wt, "ls-files", "--others", "--exclude-standard"), "project/unrelated\n")

    def test_local_to_worktree(self):
        context(self.wt, init=True)
        self.path.write_text("main work")
        other = Path(self.wt, "other")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        self.assertEqual(context(str(other), init=True), "")
        self.assertEqual(context(self.wt), "main work")

    def test_no_symlink_reads_or_tracked_writes(self):
        self.path.parent.mkdir()
        self.path.symlink_to("../src")
        with self.assertRaises(store.StoreError):
            context(self.wt)
        self.path.unlink()
        commit(self.wt, {"project/CONTEXT.md": "existing"})
        with self.assertRaises(store.StoreError):
            context(self.wt, init=True)

    def test_notes_do_not_change_or_leak_into_messages(self):
        sha = commit(self.wt, {}, "Choice\n\nPlain\x1fbody")
        git(self.wt, "notes", "--ref=other", "add", "-m", "private", sha)
        git(self.wt, "config", "notes.displayRef", "refs/notes/other")
        git(self.wt, "notes", "--ref=vr", "add", "-m", "Reason\n\nMore\x1ftext", sha)
        commit(self.wt, {}, "Next")
        nodes, _, _ = gitx.graph(self.wt, None)
        self.assertEqual([n["note"] for n in nodes], ["", "Reason\n\nMore\x1ftext", ""])
        self.assertEqual(nodes[1]["body"], "Plain\x1fbody")
        self.assertEqual(nodes[1]["subject"], "Choice")
        git(self.wt, "notes", "--ref=vr", "remove", sha)
        self.assertFalse(any(n["note"] for n in gitx.graph(self.wt, None)[0]))
