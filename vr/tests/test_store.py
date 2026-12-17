import multiprocessing
import os
import shutil
import tempfile
import unittest

from vr import anchor, store
from vr.tests.test_gitx import git, make_repo

FIXTURE = '''---
id: T-003
status: resolved
path: lib/i18n/loader.go
side: new
lines: [42, 43]
commit: be514a325
dirty: false
snippet: ["\\tfor _, f := range files {", "\\t\\tdata, _ := os.ReadFile(f)"]
before: ["func Load(dir string) (*Catalog, error) {", "\\tfiles, err := filepath.Glob(dir + \\"/*.json\\")", "\\tif err != nil { return nil, err }"]
after: ["\\t\\tvar m map[string]string", "\\t\\tjson.Unmarshal(data, &m)", "\\t}"]
resolution: {"by": "claude", "kind": "code-change", "commit": "worktree", "comment": "c3", "at": "2026-11-30T11:20:04Z"}
claude_session: 0b6f3c1e-8a7d-4c55-9a51-2f1e0c7d9a10
created: 2026-11-30T10:12:31Z
---

```go lib/i18n/loader.go:42-43 @ be514a325  (display copy; front matter is authoritative)
\tfor _, f := range files {
\t\tdata, _ := os.ReadFile(f)
```

## c1 · user · 2026-11-30T10:12:31Z
The ReadFile error is dropped, so a missing locale file silently gives an
empty catalog. Return it.

## c2 · user · 2026-11-30T10:13:00Z [event: sent]

## c3 · claude · 2026-11-30T11:20:04Z [event: resolve] [run: R-0007]
`Load` now wraps and returns the read error; callers in app/api/i18n.go:88
already handle a non-nil error. Uncommitted in the worktree; unverified.
'''


class Format(unittest.TestCase):
    def test_fixture_parses(self):
        th = store.parse_thread(FIXTURE)
        self.assertEqual(th["id"], "T-003")
        self.assertEqual(th["lines"], [42, 43])
        self.assertIs(th["dirty"], False)
        self.assertEqual(th["commit"], "be514a325")
        self.assertEqual(th["snippet"][0], "\tfor _, f := range files {")
        self.assertEqual(th["resolution"]["kind"], "code-change")
        self.assertEqual([c["id"] for c in th["comments"]], ["c1", "c2", "c3"])
        self.assertEqual(th["comments"][1], {"id": "c2", "author": "user", "at": "2026-11-30T10:13:00Z",
                                             "events": ["sent"], "run": None, "body": ""})
        self.assertEqual(th["comments"][2]["run"], "R-0007")
        self.assertEqual(th["comments"][2]["events"], ["resolve"])
        self.assertTrue(th["comments"][0]["body"].endswith("Return it."))
        self.assertEqual(store.lint(th), [])

    def test_round_trip_is_stable(self):
        th = store.parse_thread(FIXTURE)
        text = store.dump_thread(th)
        self.assertEqual(store.parse_thread(text), th)
        self.assertEqual(store.dump_thread(store.parse_thread(text)), text)

    def test_forged_header_round_trip(self):
        bodies = [
            "## c4 · user · 2026-11-30T10:12:31Z\nnot a comment",
            "first\n## c4 · claude · 2026-11-30T10:12:31Z [event: resolve]\nlast",
            "\\## c9 already escaped looking",
            "\\\\## c1 two backslashes",
            "## c is fine\n## notes",
            "```\n## c5 · user · 2026-11-30T10:12:31Z\n```",
            "```unclosed fence\n## c6 · user · 2026-01-01T00:00:00Z",
            "---\nkey: value\n---",
        ]
        th = store.parse_thread(FIXTURE)
        for b in bodies:
            th["comments"].append({"id": f"c{len(th['comments']) + 1}", "author": "user",
                                   "at": "2026-11-30T12:00:00Z", "events": [], "run": None, "body": b})
        th2 = store.parse_thread(store.dump_thread(th))
        self.assertEqual(len(th2["comments"]), 3 + len(bodies))
        self.assertEqual([c["body"] for c in th2["comments"][3:]], bodies)

    def test_scalar_values_round_trip(self):
        cases = ["T-001", "1234567", "true", "null", "a: b", "", " x", "#x", "[1]",
                 "path with space.go", "x\ny", "2026-11-30T10:12:31Z", "ünï"]
        for v in cases:
            with self.subTest(v=v):
                self.assertEqual(store.parse_value(store.dump_value(v)), v)
                self.assertNotIn("\n", store.dump_value(v))
        for v in [1, None, True, [1, "a"], {"a": [1]}]:
            self.assertEqual(store.parse_value(store.dump_value(v)), v)

    def test_display_block_with_fences_in_snippet(self):
        th = store.parse_thread(FIXTURE)
        th["snippet"] = ["```", "## c9 · user · 2026-11-30T10:12:31Z", "````"]
        th2 = store.parse_thread(store.dump_thread(th))
        self.assertEqual(th2["snippet"], th["snippet"])
        self.assertEqual(len(th2["comments"]), 3)

    def test_no_display_block_for_binary_snippets(self):
        th = store.parse_thread(FIXTURE)
        th["snippet"] = ["\x89PNG\r\0\0IHDR"]  # from before vr knew binaries
        text = store.dump_thread(th)
        self.assertNotIn("\0", text)
        self.assertEqual(store.parse_thread(text)["snippet"], th["snippet"])  # JSON-escaped
        th.update(snippet=[], binary=True)
        text = store.dump_thread(th)
        self.assertIn("binary: true", text)
        self.assertNotIn("```", text)

    def test_parse_errors(self):
        for bad in ["no front matter", "---\nid: T-001\n", "---\nnot a pair\n---\n",
                    FIXTURE.replace("## c2 · user · 2026-11-30T10:13:00Z", "## c2 user 2026")]:
            with self.subTest(bad=bad[:30]):
                with self.assertRaises(store.ParseError):
                    store.parse_thread(bad)

    def test_derive(self):
        def th(status, *comments):
            return store.derive({"status": status, "comments": [
                {"id": f"c{i}", "author": a, "at": "x", "events": ev, "run": None, "body": b}
                for i, (a, b, ev) in enumerate(comments, 1)]})
        rows = [
            # status, comments, waitingOn, intent, sent
            ("open", [("user", "Why is this here?", [])], "claude", "question", False),
            ("open", [("user", "is this needed?? x", [])], "claude", "question", False),
            ("open", [("user", "Return the error.", [])], "claude", "change", False),
            ("open", [("user", "Fix", []), ("claude", "Done", [])], "user", "change", False),
            ("open", [("user", "Fix", []), ("user", "", ["sent"])], "claude", "change", True),
            ("open", [("user", "Fix", []), ("user", "", ["sent"]), ("claude", "ok", [])], "user", "change", False),
            ("open", [("claude", "Fix", []), ("user", "", ["sent"])], "claude", "change", True),
            # Claude's bookkeeping (a `vr sync` repin) is not an answer: still sent
            ("open", [("user", "Fix", []), ("user", "", ["sent"]), ("claude", "", ["repin"])],
             "claude", "change", True),
            ("open", [("user", "Fix", []), ("user", "", ["sent"]),
                      ("claude", "Repinned: a → b", ["repin"]), ("claude", "Done.", [])],
             "user", "change", False),
            ("resolved", [("user", "Fix", []), ("user", "", ["sent"])], "none", "change", False),
            # a bare resolve + reopen (an undo) gives the turn back
            ("open", [("user", "Fix", []), ("claude", "Done", []), ("user", "", ["resolve"]),
                      ("user", "", ["reopen"])], "user", "change", False),
            ("open", [("user", "Fix", []), ("claude", "Done", []), ("user", "", ["resolve"]),
                      ("user", "Not yet: also the docs.", ["reopen"])], "claude", "change", False),
        ]
        for status, cs, w, i, s in rows:
            with self.subTest(cs=cs):
                d = th(status, *cs)
                self.assertEqual((d["waitingOn"], d["intent"], d["sent"]), (w, i, s))

    def test_first_line(self):
        th = {"comments": [{"body": ""}, {"body": "Short one\nmore"}]}
        self.assertEqual(store.first_line(th), "Short one")
        long = {"comments": [{"body": "x" * 80}]}
        self.assertEqual(store.first_line(long), "x" * 67 + "...")
        self.assertEqual(len(store.first_line(long)), 70)
        self.assertEqual(store.first_line({"comments": []}), "")

    def test_slug(self):
        self.assertEqual(store.slugify("app/api/auth.go"), "app-api-auth")
        self.assertEqual(store.slugify("lib/i18n/loader.go"), "lib-i18n-loader")
        self.assertEqual(store.slugify("frontend/packages/app/src/components/studio/accept.ts"),
                         "app-src-components-studio-accept")


def _writer(wt, archive, tid, n, who):
    os.environ["VR_ARCHIVE_DIR"] = archive
    s = store.Store(wt)
    for i in range(n):
        s.apply({"op": "comment", "thread": tid, "body": f"{who} {i}"}, "user")
        s.apply({"op": "create", "path": "a.txt", "lines": [1, 1], "body": f"new {who} {i}"}, "user")


class StoreOps(unittest.TestCase):
    def setUp(self):
        self.archive = tempfile.mkdtemp(prefix="vr-archive-")
        os.environ["VR_ARCHIVE_DIR"] = self.archive
        self.wt = make_repo({"a.txt": "one\ntwo\nthree\n"}, branch="feat/x")
        self.s = store.Store(self.wt)

    def tearDown(self):
        os.environ.pop("VR_ARCHIVE_DIR", None)
        shutil.rmtree(self.archive, ignore_errors=True)
        shutil.rmtree(self.wt, ignore_errors=True)

    def create(self, body="Return the error.", author="user", **kw):
        a = anchor.capture(self.wt, "a.txt", [2, 3])
        return self.s.apply({"op": "create", "anchor": a, "body": body, **kw}, author)

    def test_thread_is_local_without_project_setup(self):
        self.create()
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")
        self.assertFalse(os.path.exists(os.path.join(self.wt, "project", "CONTEXT.md")))

    def test_layout_and_key(self):
        self.assertEqual(self.s.key, "feat__x")
        th = self.create()
        self.assertEqual(th["id"], "T-001")
        self.assertEqual(th["file"], os.path.join(self.wt, "project", "reviews", "feat__x",
                                                  "threads", "T-001-a.md"))
        mirror = os.path.join(self.archive, os.path.basename(self.wt), "feat__x", "threads", "T-001-a.md")
        with open(th["file"]) as f, open(mirror) as g:
            self.assertEqual(f.read(), g.read())
        self.assertEqual(os.path.basename(self.s.lock_path), "vr.lock")
        self.assertTrue(self.s.lock_path.endswith(os.path.join(".git", "vr.lock")))
        git(self.wt, "checkout", "-q", "--detach")
        self.assertEqual(store.review_key(self.wt), os.path.basename(self.wt))

    def test_key_during_rebase_stop(self):
        # Regression: a stopped rebase detaches HEAD; the key must stay the branch's.
        from vr.tests.test_gitx import commit
        wt = make_repo({"f.txt": "base\n"})
        git(wt, "checkout", "-q", "-b", "feat/x")
        commit(wt, {"f.txt": "feat\n"})
        git(wt, "checkout", "-q", "main")
        commit(wt, {"f.txt": "main\n"})
        git(wt, "checkout", "-q", "feat/x")
        with self.assertRaises(Exception):
            git(wt, "rebase", "main")  # conflicts and stops
        self.assertIsNone(store.gitx.current_branch(wt))
        self.assertEqual(store.review_key(wt), "feat__x")
        git(wt, "rebase", "--abort")
        git(wt, "bisect", "start")
        git(wt, "bisect", "bad")
        git(wt, "checkout", "-q", "--detach", "main")
        self.assertEqual(store.review_key(wt), "feat__x")

    def test_ops(self):
        th = self.create(claude_session=None)
        self.assertEqual((th["status"], th["waitingOn"], th["snippet"]), ("open", "claude", ["two", "three"]))
        th = self.s.apply({"op": "event", "thread": "T-001", "event": "sent"}, "user")
        self.assertTrue(th["sent"])
        th = self.s.apply({"op": "comment", "thread": "T-001", "body": "Done.\n## c9 · x · 2026Z",
                           "run": "R-0001", "claude_session": "sess-1"}, "claude")
        self.assertEqual(th["comments"][-1]["body"], "Done.\n## c9 · x · 2026Z")
        self.assertEqual((th["sent"], th["waitingOn"], th["claude_session"]), (False, "user", "sess-1"))
        th = self.s.apply({"op": "resolve", "thread": "T-001", "kind": "code-change",
                           "commit": "worktree", "body": "Fixed."}, "claude", at="2026-11-30T11:00:00Z")
        self.assertEqual(th["status"], "resolved")
        self.assertEqual(th["resolution"], {"by": "claude", "kind": "code-change", "commit": "worktree",
                                            "comment": "c4", "at": "2026-11-30T11:00:00Z"})
        self.assertEqual(th["comments"][-1]["events"], ["resolve"])
        th = self.s.apply({"op": "reopen", "thread": "T-001"}, "user")
        self.assertEqual((th["status"], th.get("resolution")), ("open", None))
        self.assertEqual(th["claude_session"], "sess-1")
        self.assertEqual([c["id"] for c in th["comments"]], ["c1", "c2", "c3", "c4", "c5"])
        # The set op went with the headless jobs (it wrote their session ids).
        with self.assertRaises(store.StoreError):
            self.s.apply({"op": "set", "thread": "T-001", "fields": {"claude_session": "s2"}}, "user")
        self.assertEqual(self.s.check(), [])

    def test_legacy_job_fields_load_and_round_trip(self):
        # A thread written by the removed headless Claude jobs: a
        # claude_job_session key, a [run: R-n] tag, ask-fix and late events.
        th = self.create()
        with open(th["file"]) as f:
            text = f.read()
        text = text.replace("\ncreated: ", "\nclaude_job_session: job-sess-1\ncreated: ", 1)
        text += ("\n## c2 · user · 2026-11-30T10:13:00Z [event: ask-fix]\n\n"
                 "## c3 · claude · 2026-11-30T10:14:00Z [event: late] [run: R-0007]\nDone before you asked.\n")
        with open(th["file"], "w") as f:
            f.write(text)
        th = self.s.get("T-001")
        self.assertFalse(th.get("broken"), th.get("error"))
        self.assertEqual(store.lint(th), [])
        self.assertEqual(th["claude_job_session"], "job-sess-1")
        self.assertEqual((th["comments"][1]["events"], th["comments"][2]["run"]), (["ask-fix"], "R-0007"))
        # The late reply is bookkeeping: the user's ask still waits on Claude.
        self.assertEqual(th["waitingOn"], "claude")
        self.s.apply({"op": "comment", "thread": "T-001", "body": "ok"}, "user")
        with open(th["file"]) as f:
            after = f.read()
        self.assertTrue(after.startswith(text.split("\n---\n", 1)[0]), "front matter reordered")
        self.assertIn("[event: late] [run: R-0007]", after)
        self.assertEqual(self.s.check(), [])

    def test_resolve_and_reopen_need_the_other_state(self):
        # Regression: a repeated or stale resolve (double key press, a second
        # tab) appended a second resolve event and changed the kind.
        self.create()
        self.s.apply({"op": "resolve", "thread": "T-001", "kind": "answered"}, "user")
        with self.assertRaises(store.StateError) as cm:
            self.s.apply({"op": "resolve", "thread": "T-001", "kind": "wontfix"}, "user")
        self.assertIn("already resolved", str(cm.exception))
        th = self.s.get("T-001")
        self.assertEqual((th["resolution"]["kind"], len(th["comments"])), ("answered", 2))
        self.s.apply({"op": "reopen", "thread": "T-001"}, "user")
        with self.assertRaises(store.StateError):
            self.s.apply({"op": "reopen", "thread": "T-001"}, "user")
        self.assertEqual(len(self.s.get("T-001")["comments"]), 3)

    def test_lock_is_reentrant_within_a_thread(self):
        self.create()
        with self.s.lock():
            with self.s.lock():
                pass
            th = self.s.apply({"op": "event", "thread": "T-001", "event": "sent"}, "user")
        self.assertTrue(th["sent"])

    def test_can_send(self):
        th = self.create()
        self.assertTrue(store.can_send(th))
        th = self.s.apply({"op": "event", "thread": "T-001", "event": "sent"}, "user")
        self.assertEqual((store.can_send(th), store.why_not_send(th)), (False, "T-001 is already sent"))
        th = self.s.apply({"op": "comment", "thread": "T-001", "body": "ok"}, "claude")
        self.assertEqual(store.why_not_send(th), "T-001 is your turn: reply first")

    def test_rejects_bad_ops(self):
        self.create()
        bad = [
            ({"op": "comment", "thread": "T-001", "body": "  "}, "user"),
            ({"op": "comment", "thread": "T-099", "body": "x"}, "user"),
            ({"op": "event", "thread": "T-001", "event": "nope"}, "user"),
            ({"op": "resolve", "thread": "T-001", "kind": "nope"}, "user"),
            ({"op": "set", "thread": "T-001", "fields": {"status": "resolved"}}, "user"),
            ({"op": "frobnicate", "thread": "T-001"}, "user"),
            ({"op": "comment", "thread": "T-001", "body": "x"}, "bad author"),
            ({"op": "create", "path": "a.txt", "lines": [3, 1], "body": "x"}, "user"),
        ]
        for op, who in bad:
            with self.subTest(op=op):
                with self.assertRaises(store.StoreError):
                    self.s.apply(op, who)

    def test_ids_skip_archive_and_broken(self):
        self.create()
        self.create()
        os.unlink(self.s.path_of("T-002"))  # still in the archive
        self.assertEqual(self.create()["id"], "T-003")
        with open(os.path.join(self.s.threads_dir, "T-004-hand.md"), "w") as f:
            f.write("---\nid T-004\n")
        rows = self.s.list()
        self.assertEqual([r["id"] for r in rows], ["T-001", "T-003", "T-004"])
        self.assertTrue(rows[-1]["broken"])
        self.assertIn("error", rows[-1])
        self.assertEqual(self.create()["id"], "T-005")
        with self.assertRaises(store.StoreError):
            self.s.apply({"op": "comment", "thread": "T-004", "body": "x"}, "user")
        probs = self.s.check()
        self.assertEqual([p["id"] for p in probs], ["T-004"])

    def test_bad_front_matter_is_a_broken_row(self):
        # A hand edit that parses but makes no sense: not a thread to place,
        # count or filter, but a broken row naming the problem (as vr check).
        th = self.create()
        path = self.s.path_of(th["id"])
        with open(path) as f:
            good = f.read()
        for old, new, why in (("lines: [", "lines: [oops, ", "bad lines"),
                              ("status: open", "status: opne", "bad status 'opne'")):
            with self.subTest(why=why):
                with open(path, "w") as f:
                    f.write(good.replace(old, new, 1))
                row = self.s.get(th["id"])
                self.assertTrue(row["broken"])
                self.assertIn(why, row["error"])
                self.assertNotIn("status", row)
                self.assertEqual(self.s.check()[0]["problems"], row["problems"])
                with self.assertRaises(store.StoreError):
                    self.s.apply({"op": "comment", "thread": th["id"], "body": "x"}, "user")
        with open(path, "w") as f:
            f.write(good)
        self.assertFalse(self.s.get(th["id"])["broken"])

    def test_restore(self):
        self.create()
        self.create()
        shutil.rmtree(self.s.dir)
        self.assertEqual(self.s.list(), [])
        self.assertEqual(self.s.restore(), ["T-001", "T-002"])
        self.assertEqual([t["id"] for t in self.s.list()], ["T-001", "T-002"])
        self.assertEqual(self.s.restore(), [])

    def test_hand_edit_is_reparsed(self):
        th = self.create()
        with open(th["file"]) as f:
            text = f.read()
        with open(th["file"], "w") as f:
            f.write(text + "\n## c2 · user · 2026-11-30T12:00:00Z\nAdded by hand.\n")
        th = self.s.apply({"op": "comment", "thread": "T-001", "body": "via vr"}, "claude")
        self.assertEqual([c["body"] for c in th["comments"]], ["Return the error.", "Added by hand.", "via vr"])
        self.assertEqual(th["comments"][-1]["id"], "c3")

    def test_concurrent_writers_lose_nothing(self):
        self.create()
        n, procs = 15, 4
        ctx = multiprocessing.get_context("fork")
        ps = [ctx.Process(target=_writer, args=(self.wt, self.archive, "T-001", n, f"w{k}"))
              for k in range(procs)]
        for p in ps:
            p.start()
        for p in ps:
            p.join(60)
            self.assertEqual(p.exitcode, 0)
        th = self.s.get("T-001")
        self.assertEqual(len(th["comments"]), 1 + n * procs)
        self.assertEqual(len({c["id"] for c in th["comments"]}), 1 + n * procs)
        bodies = {c["body"] for c in th["comments"]}
        for k in range(procs):
            for i in range(n):
                self.assertIn(f"w{k} {i}", bodies)
        rows = self.s.list()
        self.assertEqual(len(rows), 1 + n * procs)
        self.assertEqual(len({r["id"] for r in rows}), len(rows))
        self.assertFalse(any(r["broken"] for r in rows))
        self.assertEqual(self.s.check(), [])
        leftovers = [f for f in os.listdir(self.s.threads_dir) if f.startswith(".vr-")]
        self.assertEqual(leftovers, [])


if __name__ == "__main__":
    unittest.main()
