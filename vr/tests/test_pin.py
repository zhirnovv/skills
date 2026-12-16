import os
import shutil
import tempfile
import unittest
from unittest import mock

from vr import anchor, gitx, pin, store
from vr.tests.test_anchor import BASE, delete_lines, insert_above, replace_line
from vr.tests.test_gitx import commit, git, make_repo


class PinFixture(unittest.TestCase):
    """A branch feat/x with one commit (f.txt = BASE) and T-001 on its lines 10-12."""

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


class Pins(PinFixture):
    """The four pin states, and repinning orphans."""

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
        self.assertEqual(pin.auto_repin(self.st), {"repinned": [self.th["id"]], "failed": []})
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
        self.assertEqual(pin.auto_repin(self.st), {"repinned": [], "failed": []})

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
        self.assertEqual(set(pin.NEEDS), {"discard"})
        for p in ("outdated", "orphan", "lost"):
            self.assertEqual(pin.why_not("discard", th, p), "")
        self.assertIn("pinned to its code", pin.why_not("discard", th, "pinned"))

    def test_discard_is_a_resolution(self):
        th = self.st.apply({"op": "resolve", "thread": self.th["id"], "kind": "discarded"}, "user")
        self.assertEqual((th["status"], th["resolution"]["kind"]), ("resolved", "discarded"))



class SyncTest(PinFixture):
    """pin.sync: one pass re-placing every open thread (`vr sync`, Repin N)."""

    def ncomments(self, tid=None):
        return len(self.st.get(tid or self.th["id"])["comments"])

    def short(self, rev="HEAD"):
        return gitx.short(git(self.wt, "rev-parse", rev).strip())

    def write(self, text):
        with open(os.path.join(self.wt, "f.txt"), "w") as f:
            f.write(text)

    def test_untouched_and_shifted_threads_are_ok_and_not_written(self):
        rep = pin.sync(self.st)
        self.assertEqual(rep["counts"], {"open": 1, "ok": 1, "repinned": 0, "outdated": 0,
                                         "orphan": 0, "lost": 0, "failed": 0, "broken": 0})
        self.assertNotIn("ok", {k for k in rep if isinstance(rep[k], list)})
        sha = commit(self.wt, {"f.txt": insert_above(3, 2)(BASE)})
        rep = pin.sync(self.st)
        self.assertEqual((rep["counts"]["ok"], rep["head"]), (1, gitx.short(sha)))
        self.assertEqual(self.ncomments(), 1)  # D3: a pinned thread is not re-captured

    def test_amend_with_identical_code_repins(self):
        self.amend(insert_above(2, 3))
        rep = pin.sync(self.st, "claude")
        self.assertEqual([x["id"] for x in rep["repinned"]], [self.th["id"]])
        x = rep["repinned"][0]
        self.assertEqual((x["from"], x["to"], x["was"], x["lines"]), ("f.txt:10-12", "f.txt:13-15", "10-12", [13, 15]))
        self.assertEqual((x["title"], x["intent"], x["anchorState"]), ("Why line 11?", "question", "moved"))
        th = self.st.get(self.th["id"])
        self.assertEqual((th["comments"][-1]["events"], th["comments"][-1]["author"]), (["repin"], "claude"))
        self.assertEqual(self.info()["pin"], "pinned")
        self.assertEqual(pin.sync(self.st)["counts"]["ok"], 1)  # idempotent

    def test_amend_with_nearly_identical_code_is_asked_not_repinned(self):
        self.amend(replace_line(11, "line11;"))
        rep = pin.sync(self.st)
        self.assertEqual(rep["repinned"], [])
        o = rep["orphan"][0]
        self.assertEqual((o["id"], o["repinTo"], o["anchorState"]), (self.th["id"], [10, 12], "changed"))
        self.assertIn("% similar", o["why"])
        self.assertEqual(self.ncomments(), 1)
        rep = pin.sync(self.st, near=True)  # the page's Repin N
        self.assertEqual([x["id"] for x in rep["repinned"]], [self.th["id"]])
        self.assertEqual(self.info()["pin"], "pinned")

    def test_later_commit_editing_the_lines_is_outdated_with_its_commit(self):
        sha = commit(self.wt, {"f.txt": replace_line(11, "line11 edited")(BASE)})
        rep = pin.sync(self.st)
        o = rep["outdated"][0]
        self.assertEqual((o["id"], o["suggestedCommit"], o["fileExists"]), (self.th["id"], gitx.short(sha), True))
        self.assertEqual(self.st.get(self.th["id"])["status"], "open")  # never resolves
        self.assertEqual(self.ncomments(), 1)

    def test_uncommitted_edit_is_outdated_in_the_worktree(self):
        self.write(replace_line(11, "line11 edited")(BASE))
        self.assertEqual(pin.sync(self.st)["outdated"][0]["suggestedCommit"], "worktree")
        self.assertNotIn("suggestedCommit", pin.sync(self.st, suggest=False)["outdated"][0])

    def test_orphan_whose_code_is_gone_and_lost(self):
        self.amend(lambda t: t.replace("line10\nline11\nline12\n", "completely\ndifferent\nstuff here now\n"))
        o = pin.sync(self.st)["orphan"][0]
        self.assertEqual((o["id"], o["repinTo"]), (self.th["id"], None))
        self.amend(delete_lines(6, 16))
        rep = pin.sync(self.st)
        self.assertEqual(([x["id"] for x in rep["lost"]], rep["counts"]["lost"]), ([self.th["id"]], 1))
        self.assertIn("not found", rep["lost"][0]["why"])

    def test_resolved_threads_are_skipped(self):
        self.st.apply({"op": "resolve", "thread": self.th["id"], "kind": "answered"}, "user")
        self.amend(insert_above(2, 3))
        rep = pin.sync(self.st)
        self.assertEqual((rep["counts"]["open"], rep["repinned"]), (0, []))

    def test_dry_run_writes_nothing(self):
        self.amend(insert_above(2, 3))
        rep = pin.sync(self.st, dry=True)
        self.assertTrue(rep["dry"])
        self.assertEqual([x["to"] for x in rep["repinned"]], ["f.txt:13-15"])
        self.assertEqual((self.ncomments(), self.info()["pin"]), (1, "orphan"))

    def test_held_mid_merge(self):
        self.amend(insert_above(2, 3))
        git(self.wt, "checkout", "-q", "-b", "other", "HEAD~1")
        commit(self.wt, {"f.txt": "other\n"})
        git(self.wt, "checkout", "-q", "feat/x")
        with self.assertRaises(Exception):
            git(self.wt, "merge", "-q", "other")
        with self.assertRaisesRegex(store.StateError, "Nothing synced: a merge is in progress"):
            pin.sync(self.st)
        self.assertEqual(self.ncomments(), 1)

    def test_held_mid_bisect(self):
        commit(self.wt, {"g.txt": "1\n"})
        commit(self.wt, {"g.txt": "2\n"})
        self.amend(insert_above(2, 3))  # T-001's commit left; its code moved
        git(self.wt, "bisect", "start", "HEAD", "HEAD~3")
        self.addCleanup(lambda: git(self.wt, "bisect", "reset"))
        rs = gitx.repo_state(self.wt)
        self.assertEqual((rs["op"], rs["branch"]), ("bisect", "feat/x"))
        self.assertIn("a bisect is in progress", pin.why_held(self.wt))
        self.assertEqual(self.st.key, "feat__x")
        with self.assertRaisesRegex(store.StateError, "Nothing synced: a bisect"):
            pin.sync(self.st)
        self.assertEqual(self.ncomments(), 1)

    def test_a_claude_repin_keeps_the_thread_sent(self):
        self.st.apply({"op": "event", "thread": self.th["id"], "event": "sent"}, "user")
        self.amend(insert_above(2, 3))
        rep = pin.sync(self.st, "claude")
        self.assertTrue(rep["repinned"][0]["sent"])
        th = self.st.get(self.th["id"])
        self.assertEqual((th["sent"], th["comments"][-1]["author"]), (True, "claude"))

    def test_a_failed_repin_does_not_stop_the_pass(self):
        a = anchor.capture(self.wt, "f.txt", [3, 4])
        t2 = self.st.apply({"op": "create", "anchor": a, "body": "Two"}, "user")["id"]
        a = anchor.capture(self.wt, "f.txt", [17, 18])
        t3 = self.st.apply({"op": "create", "anchor": a, "body": "Three"}, "user")["id"]
        self.amend(insert_above(1, 2))
        real = pin.repin

        def flaky(st, th, *a, **k):
            if th["id"] == t2:
                raise gitx.GitError(["x"], 1, "disk on fire")
            return real(st, th, *a, **k)
        with mock.patch.object(pin, "repin", flaky):
            rep = pin.sync(self.st)
        self.assertEqual([x["id"] for x in rep["repinned"]], [self.th["id"], t3])
        self.assertEqual(rep["failed"], [{"id": t2, "error": "git x failed (1): disk on fire"}])
        self.assertEqual([pin.pin_of(self.wt, self.st.get(t)) for t in (self.th["id"], t2, t3)],
                         ["pinned", "orphan", "pinned"])

    def test_rechecks_under_the_lock_before_writing(self):
        # Another writer repins between the classify and the write: sync
        # sees it pinned on the re-check and leaves it alone.
        self.amend(insert_above(2, 3))
        real, calls = pin.info, []

        def info(wt, th, live=None):
            calls.append(th["id"])
            i = real(wt, th, live)
            return i if len(calls) == 1 else dict(i, pin="pinned", repinTo=None)
        with mock.patch.object(pin, "info", info):
            rep = pin.sync(self.st)
        self.assertEqual((rep["repinned"], rep["counts"]["ok"], len(calls)), ([], 1, 2))
        self.assertEqual(self.ncomments(), 1)

    def _mid_pass(self, edit):
        """sync with edit(text) -> text saved to f.txt just before the capture."""
        real = anchor.capture

        def capture(wt, path, lines, **kw):
            with open(os.path.join(self.wt, "f.txt")) as f:
                self.write(edit(f.read()))
            return real(wt, path, lines, **kw)
        with mock.patch.object(anchor, "capture", capture):
            return pin.sync(self.st)

    def test_file_saved_mid_pass_is_read_from_the_pass_snapshot(self):
        # An editor save between the pass's snapshot and the write: the
        # capture reads the snapshot the thread was placed in.
        self.amend(insert_above(2, 3))
        rep = self._mid_pass(lambda t: "NEW1\nNEW2\n" + t)
        self.assertEqual(rep["repinned"][0]["to"], "f.txt:13-15")
        th = self.st.get(self.th["id"])
        self.assertEqual((th["lines"], th["snippet"]), ([13, 15], ["line10", "line11", "line12"]))

    def test_file_reverted_mid_pass_fails_instead_of_misplacing(self):
        # The snapshot has an uncommitted insert above the code; it is
        # reverted before the write, so HEAD's lines at repinTo are other
        # code: nothing is written and the thread waits for the next pass.
        self.amend(insert_above(2, 3))
        with open(os.path.join(self.wt, "f.txt")) as f:
            head = f.read()
        self.write("NEW1\nNEW2\n" + head)
        rep = self._mid_pass(lambda t: head)
        self.assertEqual(rep["repinned"], [])
        self.assertEqual([x["id"] for x in rep["failed"]], [self.th["id"]])
        self.assertIn("changed during the pass", rep["failed"][0]["error"])
        self.assertEqual(self.ncomments(), 1)
        self.assertEqual(self.info()["pin"], "orphan")
        rep = pin.sync(self.st)  # the next pass places it on the code where it now is
        self.assertEqual(rep["repinned"][0]["to"], "f.txt:13-15")
        self.assertEqual(self.st.get(self.th["id"])["snippet"], ["line10", "line11", "line12"])

    def test_rebase_started_mid_pass_holds_the_write(self):
        self.amend(insert_above(2, 3))
        held = "a rebase is in progress, so pin states are provisional until it is finished or aborted"
        with mock.patch.object(pin, "why_held", side_effect=["", held]):
            rep = pin.sync(self.st)
        self.assertEqual(rep["failed"], [{"id": self.th["id"], "error": f"{self.th['id']} not repinned: {held}"}])
        self.assertEqual(self.ncomments(), 1)

    def test_auto_repin_reports_failures(self):
        self.amend(insert_above(2, 3))
        with mock.patch.object(pin, "repin", side_effect=ValueError("range past the end")):
            out = pin.auto_repin(self.st)
        self.assertEqual(out, {"repinned": [], "failed": [{"id": self.th["id"], "error": "range past the end"}]})

    def test_auto_repin_wraps_sync_with_near(self):
        self.amend(replace_line(11, "line11;"))
        self.assertEqual(pin.auto_repin(self.st), {"repinned": [self.th["id"]], "failed": []})
        self.assertEqual(self.info()["pin"], "pinned")

    def test_suggest_commit(self):
        self.assertIsNone(pin.suggest_commit(self.wt, self.st.get(self.th["id"])))
        sha = commit(self.wt, {"f.txt": replace_line(11, "line11 edited")(BASE)})
        th = self.st.get(self.th["id"])
        self.assertEqual(pin.suggest_commit(self.wt, th), gitx.short(sha))
        self.assertIsNone(pin.suggest_commit(self.wt, dict(th, side="old")))
        th = self.st.apply({"op": "resolve", "thread": th["id"], "kind": "code-change"}, "user")
        self.assertIsNone(pin.suggest_commit(self.wt, th))

if __name__ == "__main__":
    unittest.main()
