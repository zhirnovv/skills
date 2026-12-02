import os
import shutil
import tempfile
import unittest

from vr import anchor, gitx, pin, store
from vr.tests.test_anchor import BASE, delete_lines, insert_above, replace_line
from vr.tests.test_gitx import commit, git, make_repo


class Pins(unittest.TestCase):
    """The four pin states, and repinning orphans."""

    def setUp(self):
        self.archive = tempfile.mkdtemp(prefix="vr-archive-")
        os.environ["VR_ARCHIVE_DIR"] = self.archive
        self.wt = make_repo({"f.txt": "start\n"}, branch="feat/x")
        self.sha = commit(self.wt, {"f.txt": BASE}, "feature")
        self.st = store.Store(self.wt)
        a = anchor.capture(self.wt, "f.txt", [10, 12])
        self.th = self.st.apply({"op": "create", "anchor": a, "body": "Why line 11?"}, "user")

    def tearDown(self):
        os.environ.pop("VR_ARCHIVE_DIR", None)
        shutil.rmtree(self.archive, ignore_errors=True)

    def amend(self, change):
        with open(os.path.join(self.wt, "f.txt")) as f:
            text = f.read()
        with open(os.path.join(self.wt, "f.txt"), "w") as f:
            f.write(change(text))
        git(self.wt, "commit", "-q", "-a", "--amend", "-m", "feature (amended)")

    def info(self):
        return pin.info(self.wt, self.st.get(self.th["id"]))

    def test_pinned_when_untouched_or_shifted(self):
        commit(self.wt, {"f.txt": insert_above(3, 2)(replace_line(18, "x")(BASE))})
        i = self.info()
        self.assertEqual(i["pin"], "pinned")
        self.assertEqual(i["lines"], [12, 14])

    def test_outdated_when_a_later_commit_edits_the_lines(self):
        commit(self.wt, {"f.txt": replace_line(11, "line11 edited")(BASE)})
        self.assertEqual(self.info()["pin"], "outdated")

    def test_outdated_when_uncommitted_edit_touches_the_lines(self):
        with open(os.path.join(self.wt, "f.txt"), "w") as f:
            f.write(delete_lines(10, 12)(BASE))
        i = self.info()
        self.assertEqual(i["pin"], "outdated")
        self.assertIn("removed", i["why"])
        self.assertTrue(i["fileExists"])
        os.unlink(os.path.join(self.wt, "f.txt"))
        i = self.info()
        self.assertEqual((i["pin"], i["fileExists"]), ("outdated", False))

    def test_orphan_after_amend_repins_automatically(self):
        self.amend(insert_above(2, 3))
        i = self.info()
        self.assertEqual(i["pin"], "orphan")
        self.assertEqual(i["repinTo"], [13, 15])
        self.assertEqual(pin.auto_repin(self.st), [self.th["id"]])
        th = self.st.get(self.th["id"])
        self.assertEqual(th["lines"], [13, 15])
        self.assertEqual(th["commit"], git(self.wt, "rev-parse", "HEAD").strip())
        self.assertEqual(th["comments"][-1]["events"], ["repin"])
        self.assertEqual(th["waitingOn"], "claude")  # a repin doesn't change whose turn it is
        self.assertEqual(self.info()["pin"], "pinned")

    def test_orphan_with_small_edit_is_still_repinnable(self):
        self.amend(replace_line(11, "line11;"))
        i = self.info()
        self.assertEqual((i["pin"], i["repinTo"]), ("orphan", [10, 12]))

    def test_orphan_with_rewritten_code_needs_a_decision(self):
        self.amend(lambda t: t.replace("line10\nline11\nline12\n", "completely\ndifferent\nstuff here now\n"))
        i = self.info()
        self.assertEqual((i["pin"], i["repinTo"]), ("orphan", None))
        self.assertEqual(pin.auto_repin(self.st), [])

    def test_lost_when_commit_and_code_are_gone(self):
        self.amend(delete_lines(6, 16))
        self.assertEqual(self.info()["pin"], "lost")
        with self.assertRaises(store.StateError):
            pin.repin(self.st, self.st.get(self.th["id"]), "user")
        th = pin.repin(self.st, self.st.get(self.th["id"]), "user", lines=[3, 4])
        self.assertEqual(th["lines"], [3, 4])
        self.assertEqual(self.info()["pin"], "pinned")

    def test_repin_note_says_what_changed(self):
        # Regression: an in-place repin wrote 'X @ sha9 → X @ sha9'.
        head = git(self.wt, "rev-parse", "--short=7", "HEAD").strip()
        with open(os.path.join(self.wt, "f.txt"), "w") as f:
            f.write(replace_line(11, "line11 edited")(BASE))
        th = pin.repin(self.st, self.st.get(self.th["id"]), "user", lines=[10, 12])
        self.assertEqual(th["comments"][-1]["body"],
                         f"Repinned: f.txt:10-12 @ {head} → f.txt:10-12 @ {head} (uncommitted)")
        with open(os.path.join(self.wt, "f.txt"), "w") as f:
            f.write(replace_line(11, "line11 edited again")(BASE))
        th = pin.repin(self.st, self.st.get(self.th["id"]), "user", lines=[10, 12])
        self.assertEqual(th["comments"][-1]["body"],
                         f"Repinned to the code now at f.txt:10-12 @ {head} (uncommitted)")
        i = pin.info(self.wt, dict(th, commit="0123456789abcdef", dirty=False))
        self.assertIn("commit 0123456 left", i["why"])

    def test_amend_orphans_only_threads_on_the_commit(self):
        # Old-side threads hang on the merge-base and dirty ones on the
        # worktree: an amend of HEAD leaves both pinned.
        base = gitx.merge_base(self.wt)
        dirty = dict(self.st.get(self.th["id"]), dirty=True)
        old = dict(self.st.get(self.th["id"]), side="old", src=base)
        self.amend(lambda t: t.replace("line2\n", "line2 amended\n"))
        self.assertEqual(self.info()["pin"], "orphan")
        self.assertEqual(pin.pin_of(self.wt, dirty), "pinned")
        self.assertEqual(pin.depends_on(old), base)
        self.assertEqual(pin.depends_on(dirty), None)
        # Repinning the same code on the same lines adds no note.
        th = pin.repin(self.st, self.st.get(self.th["id"]), "user")
        self.assertEqual((th["comments"][-1]["events"], th["comments"][-1]["body"]), (["repin"], ""))
        self.assertEqual(self.info()["pin"], "pinned")

    def test_actions_need_their_pin_states(self):
        th = self.st.get(self.th["id"])
        self.assertEqual(pin.why_not("discard", th, "lost"), "")
        self.assertEqual(pin.why_not("triage", th, "orphan"), "")
        self.assertEqual(pin.why_not("verify", th, "outdated"), "")
        self.assertIn("pinned to its code", pin.why_not("discard", th, "pinned"))
        self.assertIn("is outdated", pin.why_not("triage", th, "outdated"))
        self.assertIn("is lost", pin.why_not("verify", th, "lost"))

    def test_discard_is_a_resolution(self):
        th = self.st.apply({"op": "resolve", "thread": self.th["id"], "kind": "discarded"}, "user")
        self.assertEqual((th["status"], th["resolution"]["kind"]), ("resolved", "discarded"))


if __name__ == "__main__":
    unittest.main()
