import json
import os
import stat
import tempfile
import textwrap
import threading
import time
import unittest
from unittest import mock

from vr import anchor, runner, store
from vr.tests.test_gitx import _TEMPS, git, make_repo, write

FAKE = textwrap.dedent(r'''
    #!/usr/bin/env python3
    import json, os, signal, sys, time
    argv = sys.argv[1:]
    if os.environ.get("FAKE_ARGV"):
        with open(os.environ["FAKE_ARGV"], "w") as f:
            json.dump({"argv": argv, "cwd": os.getcwd(), "vr_job": os.environ.get("VR_JOB"),
                       "stdin_tty": sys.stdin.isatty(), "stdin": sys.stdin.read()}, f)
    mode = os.environ.get("FAKE_CLAUDE", "success")
    def out(o):
        print(json.dumps(o), flush=True)
    out({"type": "system", "subtype": "init", "session_id": "sess-1"})
    for t in ["Looking ", "at the ", "code."]:
        out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0,
             "delta": {"type": "text_delta", "text": t}}})
    out({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "tu1", "name": "Read", "input": {"file_path": os.getcwd() + "/a.py"}}]}})
    out({"type": "assistant", "message": {"content": [
        {"type": "tool_use", "id": "tu2", "name": "Bash", "input": {"command": "make test"}}]}})
    out({"type": "user", "message": {"content": [
        {"type": "tool_result", "tool_use_id": "tu2", "is_error": True,
         "content": "Permission to use Bash has been denied because Claude Code is running in don't ask mode."}]}})
    res = {"type": "result", "subtype": "success", "is_error": False, "session_id": "sess-1",
           "total_cost_usd": 0.0123, "num_turns": 3, "result": "plain text answer",
           "permission_denials": [{"tool_name": "Bash", "tool_use_id": "tu2",
                                   "tool_input": {"command": "make test"}}]}
    if mode == "success":
        if os.environ.get("FAKE_EDIT"):
            for p in os.environ["FAKE_EDIT"].split(os.pathsep):
                with open(p, "a") as f:
                    f.write("# fixed\n")
        # The structured reply streams as StructuredOutput's input, in pieces.
        so = os.environ["FAKE_OUT"]
        out({"type": "stream_event", "event": {"type": "message_start"}})
        out({"type": "stream_event", "event": {"type": "content_block_start", "index": 1,
             "content_block": {"type": "tool_use", "id": "tu3", "name": "StructuredOutput"}}})
        for i in range(0, len(so), 7):
            out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 1,
                 "delta": {"type": "input_json_delta", "partial_json": so[i:i + 7]}}})
        if os.environ.get("FAKE_WAIT"):  # hold the result until this file exists
            while not os.path.exists(os.environ["FAKE_WAIT"]):
                time.sleep(0.02)
        res["structured_output"] = json.loads(so)
        out(res)
    elif mode == "nostruct":
        out(res)
    elif mode == "blank":  # an empty block start, an empty reply, no raw text
        out({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0,
             "delta": {"type": "text_delta", "text": ""}}})
        res.update(result="", structured_output={"reply": "", "action": "answer"})
        out(res)
    elif mode == "fail":
        if os.environ.get("FAKE_EDIT"):
            with open(os.environ["FAKE_EDIT"], "a") as f:
                f.write("# half done\n")
        print("boom: budget exceeded", file=sys.stderr, flush=True)
        res.update(subtype="error_max_budget_usd", is_error=True)
        out(res)
        sys.exit(1)
    elif mode in ("slow", "stubborn"):
        def on_int(*_):
            open(os.environ["FAKE_MARK"], "w").write("int")
            print("stub: got SIGINT", file=sys.stderr, flush=True)
            sys.exit(130)
        signal.signal(signal.SIGINT, on_int if mode == "slow" else signal.SIG_IGN)
        for _ in range(600):
            time.sleep(0.05)
        out(res)
''').lstrip()

CODE = "def load(p):\n    data = read(p)\n    return data\n\n\ndef other():\n    pass\n"


class Hub:
    def __init__(self):
        self.events, self.since = [], []

    def publish(self, ev):
        self.events.append(ev)

    def set_since(self, wt, tree):
        self.since.append((wt, tree))


class RunnerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bindir = tempfile.mkdtemp(prefix="vr-fakebin-")
        _TEMPS.append(cls.bindir)
        p = os.path.join(cls.bindir, "claude")
        with open(p, "w") as f:
            f.write(FAKE)
        os.chmod(p, os.stat(p).st_mode | stat.S_IEXEC)
        cls.saved = {k: os.environ.get(k) for k in
                     ("PATH", "VR_ARCHIVE_DIR", "FAKE_CLAUDE", "FAKE_OUT", "FAKE_EDIT",
                      "FAKE_ARGV", "FAKE_MARK", "FAKE_WAIT", "VR_CLAUDE")}
        os.environ.pop("VR_CLAUDE", None)
        os.environ["PATH"] = cls.bindir + os.pathsep + os.environ["PATH"]

    @classmethod
    def tearDownClass(cls):
        for k, v in cls.saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def setUp(self):
        self.wt = make_repo({"a.py": CODE, ".gitignore": "/project\n"})
        self.archive = tempfile.mkdtemp(prefix="vr-arch-")
        _TEMPS.append(self.archive)
        os.environ["VR_ARCHIVE_DIR"] = self.archive
        self.argv_file = os.path.join(self.archive, "argv.json")
        os.environ["FAKE_ARGV"] = self.argv_file
        os.environ["FAKE_MARK"] = os.path.join(self.archive, "mark")
        for k in ("FAKE_CLAUDE", "FAKE_OUT", "FAKE_EDIT", "FAKE_WAIT"):
            os.environ.pop(k, None)
        self.st = store.Store(self.wt)
        self.hub = Hub()

    def thread(self, body="Return the read error instead of dropping it."):
        a = anchor.capture(self.wt, "a.py", [2, 3])
        return self.st.apply({"op": "create", "anchor": a, "body": body}, "user")["id"]

    def orphan(self):
        """Amend HEAD so the threads' commit leaves the branch (code unchanged)."""
        self.amends = getattr(self, "amends", 0) + 1
        git(self.wt, "commit", "-q", "--amend", "--allow-empty", "-m", f"init (amend {self.amends})")

    def run_job(self, tid, mode="answer", out=None, fake="success", **kw):
        os.environ["FAKE_CLAUDE"] = fake
        if out is not None:
            os.environ["FAKE_OUT"] = json.dumps(out)
        job = runner.enqueue(self.hub, self.wt, tid, mode, **kw)
        self.assertEqual(job["state"], "queued")
        done = runner.wait(job["id"], timeout=30)
        self.assertNotIn(done["state"], ("queued", "running"))
        return done

    def argv(self):
        with open(self.argv_file) as f:
            return json.load(f)

    # --- success paths ----------------------------------------------------------

    def test_answer_success_writes_comment_and_session(self):
        tid = self.thread("Why is the error dropped here?")
        job = self.run_job(tid, out={"reply": "Because read() never fails.", "action": "answer",
                                     "resolve": False, "files_changed": []})
        self.assertEqual(job["state"], "done", job.get("error"))
        self.assertEqual((job["cost"], job["turns"], job["run"]), (0.0123, 3, "R-0001"))
        self.assertEqual(job["denials"], ["Bash: make test"])
        self.assertEqual(job["text"], "Looking at the code.\n\nBecause read() never fails.")
        th = self.st.get(tid)
        c = th["comments"][-1]
        self.assertEqual((c["author"], c["events"], c["run"]), ("claude", ["ask-answer"], "R-0001"))
        self.assertEqual(c["body"], "Because read() never fails.")
        self.assertEqual(th["claude_job_session"], "sess-1")
        self.assertIsNone(th.get("claude_session"))
        self.assertEqual(th["status"], "open")
        self.assertEqual(th["waitingOn"], "user")
        # raw stream kept
        runs = os.path.join(self.st.runs_dir, "R-0001.jsonl")
        with open(runs) as f:
            self.assertIn('"type": "result"', f.read())
        # command line
        a = self.argv()
        argv = a["argv"]
        self.assertEqual(argv[0], "-p")
        self.assertFalse(argv[1].startswith("-"))
        self.assertIn(f"id: {tid}", argv[1])
        self.assertIn("## now (worktree) · anchor: current", argv[1])
        self.assertIn("Mode: Answer.", argv[1])
        for flag in ("--verbose", "--include-partial-messages"):
            self.assertIn(flag, argv)
        self.assertEqual(argv[argv.index("--output-format") + 1], "stream-json")
        self.assertEqual(argv[argv.index("--permission-mode") + 1], "dontAsk")
        self.assertEqual(argv[argv.index("--max-turns") + 1], "15")
        self.assertNotIn("--max-budget-usd", argv)  # no cost cap: runs use the subscription
        rules = argv[argv.index("--append-system-prompt-file") + 1]
        self.assertTrue(os.path.isfile(rules) and rules.endswith("vr/claude-rules.md"))
        schema = json.loads(argv[argv.index("--json-schema") + 1])
        self.assertEqual(schema["properties"]["action"]["enum"],
                         ["answer", "edit", "wontfix", "need-input"])
        tools = argv[argv.index("--allowedTools") + 1]
        self.assertIn("Bash(vr show *)", tools)
        self.assertNotIn("Edit", tools)
        self.assertNotIn("--resume", argv)
        self.assertEqual(os.path.realpath(a["cwd"]), os.path.realpath(self.wt))
        self.assertEqual(a["vr_job"], "1")
        self.assertEqual(a["stdin"], "")
        # events
        states = [e["state"] for e in self.hub.events if e.get("type") == "job" and "job" in e]
        # (the denied chip republishes the running job)
        self.assertEqual([x for i, x in enumerate(states) if not i or states[i - 1] != x],
                         ["queued", "running", "done"])
        # The reply streams out of StructuredOutput's input_json_delta.
        deltas = "".join(e.get("text_delta", "") for e in self.hub.events)
        self.assertEqual(deltas, "Looking at the code.\n\nBecause read() never fails.")
        tools_ev = [(e["tool"]["name"], e["tool"]["summary"]) for e in self.hub.events if e.get("tool")]
        self.assertEqual(tools_ev, [("Read", "a.py"), ("Bash", "make test")])
        # The denied call's chip is marked (from its error tool_result and the result's denials).
        self.assertEqual([(t["id"], t["denied"]) for t in job["tools"]], [("tu1", False), ("tu2", True)])
        for e in self.hub.events:
            if e.get("type") == "job":
                self.assertEqual((e["job_id"], e["thread_id"]), (job["id"], tid))
        self.assertEqual(self.hub.since, [])  # Answer takes no snapshot

        # second ask resumes the stored session
        job2 = self.run_job(tid, out={"reply": "Also fine.", "action": "answer", "resolve": True})
        argv = self.argv()["argv"]
        self.assertEqual(argv[argv.index("--resume") + 1], "sess-1")
        self.assertEqual(job2["run"], "R-0002")
        th = self.st.get(tid)
        self.assertEqual(th["status"], "resolved")
        self.assertEqual(th["resolution"]["by"], "claude")
        self.assertEqual(th["resolution"]["kind"], "answered")

    def test_triage_repins_discards_and_keeps(self):
        tid = self.thread()
        self.orphan()
        job = self.run_job(tid, "triage", out={"reply": "Now on the return.", "action": "repin",
                                               "path": "a.py", "lines": [3, 3]})
        self.assertEqual(job["action"], "repin")
        argv = self.argv()["argv"]
        self.assertIn("Mode: Triage.", argv[1])
        self.assertIn("pin: orphan", argv[1])
        schema = json.loads(argv[argv.index("--json-schema") + 1])
        self.assertEqual(schema["properties"]["action"]["enum"], ["repin", "discard", "keep"])
        self.assertNotIn("Edit", argv[argv.index("--allowedTools") + 1])
        th = self.st.get(tid)
        self.assertEqual((th["lines"], th["status"]), ([3, 3], "open"))
        self.assertEqual([c["events"] for c in th["comments"][-2:]], [["ask-answer"], ["repin"]])
        self.assertEqual(th["waitingOn"], "user")

        self.orphan()  # repinned means pinned: orphan it again for the next triage
        self.run_job(tid, "triage", out={"reply": "Lines 50-60 don't exist.", "action": "repin", "lines": [50, 60]})
        th = self.st.get(tid)
        self.assertEqual(th["lines"], [3, 3])
        self.assertTrue(th["comments"][-1]["body"].startswith("Could not repin"))

        self.run_job(tid, "triage", out={"reply": "Can't tell.", "action": "keep", "resolve": True})
        self.assertEqual(self.st.get(tid)["status"], "open")

        self.run_job(tid, "triage", out={"reply": "The code is gone.", "action": "discard"})
        th = self.st.get(tid)
        self.assertEqual((th["status"], th["resolution"]["kind"], th["resolution"]["by"]),
                         ("resolved", "discarded", "claude"))

    def test_fix_success_resolves_marks_unverified_and_sets_since(self):
        tid = self.thread()
        os.environ["FAKE_EDIT"] = os.path.join(self.wt, "a.py")
        job = self.run_job(tid, "fix", out={"reply": "load() now returns the error.",
                                            "action": "edit", "resolve": True,
                                            "files_changed": ["a.py"]})
        self.assertEqual(job["state"], "done", job.get("error"))
        th = self.st.get(tid)
        reply, res = th["comments"][-2], th["comments"][-1]
        self.assertEqual(reply["events"], ["ask-fix"])
        self.assertIn("load() now returns the error.", reply["body"])
        self.assertIn("Unverified", reply["body"])
        self.assertEqual((res["events"], res["run"]), (["resolve"], "R-0001"))
        self.assertEqual(th["status"], "resolved")
        self.assertEqual(th["resolution"]["by"], "claude")
        self.assertEqual(th["resolution"]["kind"], "code-change")
        self.assertEqual(th["resolution"]["commit"], "worktree")
        self.assertEqual(len(self.hub.since), 1)
        tools = self.argv()["argv"]
        allowed = tools[tools.index("--allowedTools") + 1]
        self.assertIn("Edit", allowed)
        self.assertIn("Bash(gofmt *)", allowed)
        self.assertNotIn("vr show", allowed)
        self.assertIn("project/reviews/**", tools[tools.index("--disallowedTools") + 1])
        self.assertIn("Mode: Fix.", tools[1])
        # HEAD untouched, nothing committed
        self.assertEqual(git(self.wt, "rev-list", "--count", "HEAD").strip(), "1")
        # Claude's own edit doesn't trip the dirty guard on the next Fix
        tid2 = self.thread()
        os.environ.pop("FAKE_EDIT")
        job = self.run_job(tid2, "fix", out={"reply": "Already done; unverified.",
                                             "action": "edit", "resolve": False})
        self.assertEqual(job["state"], "done", job.get("error"))
        c = self.st.get(tid2)["comments"][-1]["body"]
        self.assertEqual(c, "Already done; unverified.")  # not marked twice

    def test_missing_structured_output_posts_raw_text(self):
        tid = self.thread()
        job = self.run_job(tid, fake="nostruct")
        self.assertEqual(job["state"], "done")
        self.assertEqual(job["action"], "need-input")
        th = self.st.get(tid)
        self.assertIn("plain text answer", th["comments"][-1]["body"])
        self.assertEqual(th["status"], "open")

    def test_empty_structured_reply_says_so(self):
        tid = self.thread()
        job = self.run_job(tid, fake="blank")
        self.assertEqual(job["state"], "done", job.get("error"))
        self.assertEqual(self.st.get(tid)["comments"][-1]["body"], "(Claude returned an empty reply.)")
        # Only text that says something goes out as a delta.
        deltas = [e["text_delta"] for e in self.hub.events if "text_delta" in e]
        self.assertTrue(deltas and all(deltas), deltas)

    def test_missing_claude_says_it_could_not_start(self):
        tid = self.thread()
        os.environ["VR_CLAUDE"] = os.path.join(self.archive, "no-such-claude")
        try:
            job = self.run_job(tid)
        finally:
            os.environ.pop("VR_CLAUDE", None)
        self.assertEqual(job["state"], "failed")
        self.assertTrue(job["error"].startswith("Claude Code could not be started: "), job["error"])
        self.assertIn("no-such-claude was not found", job["error"])
        self.assertEqual(len(self.st.get(tid)["comments"]), 1)

    def test_reply_scanner_decodes_the_reply_in_any_pieces(self):
        want = 'héllo "q" \\ \U0001F600 end\nline'
        src = json.dumps({"action": "x", "nested": {"reply": "no"}, "reply": want, "resolve": True})
        for step in (1, 2, 3, 7, len(src)):
            r = runner.ReplyScanner()
            self.assertEqual("".join(r.feed(src[i:i + step]) for i in range(0, len(src), step)), want)

    def test_doing_names_the_mode(self):
        self.assertEqual(runner.doing({"mode": "fix", "state": "running"}), "fixing")
        self.assertEqual(runner.doing({"mode": "triage", "state": "queued"}), "about to triage")
        self.assertEqual(runner.doing({"mode": "answer", "state": "running"}), "answering")
        self.assertIsNone(runner.doing({"mode": "fix", "state": "done"}))
        # every public job dict carries it
        job = self.run_job(self.thread(), out={"reply": "ok", "action": "answer"})
        self.assertIn("doing", job)
        self.assertIsNone(job["doing"])

    def test_terminal_session_is_never_resumed(self):
        # Regression: /v:review stores the terminal's CLAUDE_CODE_SESSION_ID as
        # claude_session; Ask Claude must not --resume it.
        a = anchor.capture(self.wt, "a.py", [2, 3])
        tid = self.st.apply({"op": "create", "anchor": a, "body": "Why?",
                             "claude_session": "terminal-sess"}, "claude")["id"]
        self.st.apply({"op": "comment", "thread": tid, "body": "And?"}, "user")
        job = self.run_job(tid, out={"reply": "ok", "action": "answer"})
        self.assertEqual(job["state"], "done", job.get("error"))
        self.assertNotIn("--resume", self.argv()["argv"])
        th = self.st.get(tid)
        self.assertEqual((th["claude_session"], th["claude_job_session"]), ("terminal-sess", "sess-1"))

    def test_output_flag_denied_in_every_mode(self):
        # Regression: git diff/log/show --output=FILE writes files.
        for mode in ("answer", "fix", "verify"):
            argv = runner.build_command(self.wt, "x", mode)
            deny = argv[argv.index("--disallowedTools") + 1]
            for g in ("diff", "log", "show"):
                self.assertIn(f"Bash(git {g} *--output*)", deny, mode)

    def test_verify_resolves_as_code_change(self):
        # Regression: "Ask Claude to verify" ran a plain Answer and resolved as answered.
        tid = self.thread()
        write(self.wt, "a.py", CODE.replace("data = read(p)", "data, err = read(p)"))
        job = self.run_job(tid, "verify", out={"reply": "Yes, the error is returned now.",
                                               "action": "answer", "resolve": True})
        self.assertEqual(job["state"], "done", job.get("error"))
        argv = self.argv()["argv"]
        self.assertIn("Mode: Verify.", argv[1])
        self.assertNotIn("Edit", argv[argv.index("--allowedTools") + 1])
        th = self.st.get(tid)
        self.assertEqual(th["comments"][-2]["events"], ["ask-answer"])
        self.assertEqual(th["status"], "resolved")
        self.assertEqual((th["resolution"]["kind"], th["resolution"]["commit"]),
                         ("code-change", "worktree"))

    # --- failure paths ---------------------------------------------------------

    def test_failed_fix_marks_claudes_partial_edits(self):
        # Regression: a failed Fix that edited files made the dirty guard blame the user.
        tid = self.thread()
        os.environ["FAKE_EDIT"] = os.path.join(self.wt, "a.py")
        job = self.run_job(tid, "fix", fake="fail")
        self.assertEqual(job["state"], "failed")
        self.assertEqual(job["edited"], ["a.py"])
        self.assertIn("a.py", job["error"])
        self.assertEqual(len(self.st.get(tid)["comments"]), 1)  # still no comment
        self.assertIsNone(runner.dirty_reason(self.wt, self.st.get(tid)))

    def test_shutdown_stops_running_job(self):
        # Regression: the server exiting orphaned the claude process group.
        tid = self.thread()
        os.environ["FAKE_CLAUDE"] = "slow"
        job = runner.enqueue(self.hub, self.wt, tid, "answer")
        self._wait_running(job["id"])
        self.assertEqual(runner.shutdown(grace=2), 1)
        done = runner.wait(job["id"], timeout=10)
        self.assertEqual(done["state"], "stopped")
        self.assertIn("shut down", done["error"])
        with open(os.environ["FAKE_MARK"]) as f:
            self.assertEqual(f.read(), "int")

    def test_failure_appends_nothing(self):
        tid = self.thread()
        job = self.run_job(tid, fake="fail")
        self.assertEqual(job["state"], "failed")
        self.assertTrue(job["error"].startswith("Stopped at the spending cap; nothing was posted."))
        self.assertIn("boom: budget exceeded", job["error"])
        self.assertEqual(len(self.st.get(tid)["comments"]), 1)
        last = [e for e in self.hub.events if "job" in e][-1]
        self.assertEqual(last["state"], "failed")
        self.assertTrue(os.path.exists(os.path.join(self.st.runs_dir, "R-0001.jsonl")))

    def test_stop_sends_sigint(self):
        tid = self.thread()
        os.environ["FAKE_CLAUDE"] = "slow"
        job = runner.enqueue(self.hub, self.wt, tid, "answer")
        self._wait_running(job["id"])
        res = runner.stop(job["id"])
        self.assertTrue(res["stopping"])
        done = runner.wait(job["id"], timeout=10)
        self.assertEqual(done["state"], "stopped")
        # The UI hears it is stopping; a user's stop is not an error (the
        # child's stderr about SIGINT is not shown as one).
        self.assertTrue(any(e.get("job", {}).get("stopping") for e in self.hub.events))
        self.assertEqual((done["stopping"], done["error"]), (False, None))
        with open(os.environ["FAKE_MARK"]) as f:
            self.assertEqual(f.read(), "int")
        self.assertEqual(len(self.st.get(tid)["comments"]), 1)
        self.assertFalse(runner.stop(job["id"]))

    def test_stop_kills_after_grace_and_queue_is_one_at_a_time(self):
        tid, tid2 = self.thread(), self.thread()
        os.environ["FAKE_CLAUDE"] = "stubborn"
        saved = runner.STOP_GRACE
        runner.STOP_GRACE = 0.5
        try:
            j1 = runner.enqueue(self.hub, self.wt, tid, "answer")
            j2 = runner.enqueue(self.hub, self.wt, tid2, "answer")
            self._wait_running(j1["id"])
            self.assertEqual(runner.get_job(j2["id"])["state"], "queued")
            with self.assertRaises(store.StateError):
                runner.enqueue(self.hub, self.wt, tid, "answer")  # already running
            # stopping the queued one drops it without running
            self.assertEqual(runner.stop(j2["id"])["state"], "stopped")
            t0 = time.monotonic()
            runner.stop(j1["id"])
            done = runner.wait(j1["id"], timeout=10)
            self.assertEqual(done["state"], "stopped")
            self.assertLess(time.monotonic() - t0, 5)
            self.assertEqual(runner.wait(j2["id"], 1)["state"], "stopped")
            self.assertIsNone(runner.get_job(j2["id"])["run"])
        finally:
            runner.STOP_GRACE = saved

    def _wait_running(self, job_id):
        for _ in range(200):
            j = runner.get_job(job_id)
            if j["state"] == "running" and os.path.exists(self.argv_file):
                time.sleep(0.2)
                return
            time.sleep(0.05)
        self.fail("job never started")

    # --- guards ------------------------------------------------------------------

    def test_dirty_guard(self):
        tid = self.thread()
        write(self.wt, "a.py", CODE + "# user edit\n")
        with self.assertRaises(store.StateError) as cm:
            runner.enqueue(self.hub, self.wt, tid, "fix")
        self.assertIn("a.py has uncommitted changes", str(cm.exception))
        # Answer is fine on a dirty file
        job = self.run_job(tid, out={"reply": "ok", "action": "answer"})
        self.assertEqual(job["state"], "done")
        # force overrides
        job = self.run_job(tid, "fix", out={"reply": "done", "action": "edit"}, force=True)
        self.assertEqual(job["state"], "done", job.get("error"))
        # a staged-but-uncommitted change is still dirty
        tid2 = self.thread()
        write(self.wt, "a.py", CODE + "# other user edit\n")
        git(self.wt, "add", "a.py")
        with self.assertRaises(store.StateError):
            runner.enqueue(self.hub, self.wt, tid2, "fix")

    def test_question_is_answer_only_and_bad_input(self):
        tid = self.thread("Why is the error dropped here?")
        with self.assertRaises(store.StateError):
            runner.enqueue(self.hub, self.wt, tid, "fix")
        with self.assertRaises(ValueError):
            runner.enqueue(self.hub, self.wt, tid, "bogus")
        with self.assertRaises(ValueError):
            runner.enqueue(self.hub, self.wt, "T-999", "answer")

    def test_ask_needs_an_open_thread_and_the_right_pin(self):
        # Regression: av/at queued paid runs on any thread, and a verify
        # 'answer' or a triage 'discard' then resolved a pinned thread.
        tid = self.thread()
        for mode, msg in (("verify", "verify is for outdated threads"),
                          ("triage", "triage is for orphan and lost threads")):
            with self.assertRaises(store.StateError) as cm:
                runner.enqueue(self.hub, self.wt, tid, mode)
            self.assertIn(f"{tid} is pinned: {msg}", str(cm.exception))
        self.assertFalse([j for j in runner.list_jobs() if j["wt"] == self.wt])
        # Outdated: verify yes, triage no.
        write(self.wt, "a.py", CODE.replace("data = read(p)", "data, err = read(p)"))
        self.assertEqual(runner.why_not_ask(self.wt, self.st.get(tid), "verify"), "")
        self.assertIn("is outdated", runner.why_not_ask(self.wt, self.st.get(tid), "triage"))
        # Resolved: no mode at all.
        self.st.apply({"op": "resolve", "thread": tid, "kind": "manual"}, "user")
        for mode in runner.MODES:
            self.assertEqual(runner.why_not_ask(self.wt, self.st.get(tid), mode),
                             f"{tid} is resolved; reopen it first")
        # Fix: not on deleted lines, nor in a file that is gone.
        git(self.wt, "checkout", "-q", "a.py")
        a = anchor.capture(self.wt, "a.py", [2, 2], side="old")
        old = self.st.apply({"op": "create", "anchor": a, "body": "Drop this."}, "user")
        self.assertIn("old side", runner.why_not_ask(self.wt, old, "fix"))
        self.assertEqual(runner.why_not_ask(self.wt, old, "answer"), "")
        tid2 = self.thread()
        os.remove(os.path.join(self.wt, "a.py"))
        self.assertIn("a.py no longer exists", runner.why_not_ask(self.wt, self.st.get(tid2), "fix"))

    def test_forced_fix_keeps_guarding_the_users_edits(self):
        # Regression: one 'fix anyway' marked the whole file as Claude's,
        # so the user's own uncommitted edit in it lost the guard.
        tid = self.thread()
        write(self.wt, "a.py", CODE + "# user edit\n")
        os.environ["FAKE_EDIT"] = os.path.join(self.wt, "a.py")
        job = self.run_job(tid, "fix", out={"reply": "done", "action": "edit"}, force=True)
        self.assertEqual(job["edited"], ["a.py"])
        tid2 = self.thread()
        why = runner.dirty_reason(self.wt, self.st.get(tid2))
        self.assertIn("a.py has uncommitted changes", why or "")
        # Committing the user's edit makes the file clean, and a Fix on a
        # clean file is Claude's own again.
        git(self.wt, "commit", "-q", "-am", "user edit")
        job = self.run_job(tid2, "fix", out={"reply": "done", "action": "edit"})
        self.assertIsNone(runner.dirty_reason(self.wt, self.st.get(tid2)))

    def test_done_fix_lists_its_edited_files(self):
        tid = self.thread()
        write(self.wt, "b.py", "x = 1\n")
        git(self.wt, "add", "b.py")
        git(self.wt, "commit", "-q", "-m", "b")
        os.environ["FAKE_EDIT"] = os.pathsep.join(os.path.join(self.wt, p) for p in ("a.py", "b.py"))
        job = self.run_job(tid, "fix", out={"reply": "edited both", "action": "edit", "resolve": False})
        self.assertEqual((job["state"], sorted(job["edited"])), ("done", ["a.py", "b.py"]))
        self.assertEqual(self.hub.events[-2]["job"]["edited"], job["edited"])

    def test_comment_during_a_run_makes_the_reply_late(self):
        # Regression: a reply posted while Claude ran was answered out of
        # order and the turn flipped to the user.
        tid = self.thread()
        wait = os.path.join(self.archive, "go")
        os.environ.update(FAKE_CLAUDE="success", FAKE_WAIT=wait,
                          FAKE_OUT=json.dumps({"reply": "Done.", "action": "answer", "resolve": True}))
        job = runner.enqueue(self.hub, self.wt, tid, "answer")
        self._wait_running(job["id"])
        self.assertEqual(runner.running_job(self.wt, tid)["id"], job["id"])
        self.st.apply({"op": "comment", "thread": tid, "body": "Also check other()."}, "user")
        open(wait, "w").close()
        done = runner.wait(job["id"], timeout=30)
        self.assertEqual((done["state"], done["late"], done["resolved"]), ("done", True, False))
        self.assertIsNone(runner.running_job(self.wt, tid))
        th = self.st.get(tid)
        c = th["comments"][-1]
        self.assertEqual((c["author"], c["events"]), ("claude", ["ask-answer", "late"]))
        self.assertIn("newer comment c2", c["body"])
        self.assertEqual((th["status"], th["waitingOn"], th["lastAuthor"]), ("open", "claude", "user"))

    def test_resolved_during_a_run_changes_nothing(self):
        # Resolved from the terminal mid-run (the server refuses that): the
        # reply is kept, but it does not resolve, repin or reopen anything.
        tid = self.thread()
        wait = os.path.join(self.archive, "go2")
        os.environ.update(FAKE_CLAUDE="success", FAKE_WAIT=wait,
                          FAKE_OUT=json.dumps({"reply": "Done.", "action": "answer", "resolve": True}))
        job = runner.enqueue(self.hub, self.wt, tid, "answer")
        self._wait_running(job["id"])
        self.st.apply({"op": "resolve", "thread": tid, "kind": "wontfix"}, "user")
        open(wait, "w").close()
        done = runner.wait(job["id"], timeout=30)
        self.assertEqual((done["state"], done["resolved"]), ("done", False))
        th = self.st.get(tid)
        self.assertEqual((th["status"], th["resolution"]["kind"]), ("resolved", "wontfix"))
        self.assertIn("resolved during the run", th["comments"][-1]["body"])

    def test_a_queued_job_rechecks_its_thread(self):
        # The thread changed while the job waited: the rules still decide.
        tid = self.thread()
        self.st.apply({"op": "resolve", "thread": tid, "kind": "manual"}, "user")
        job = {"id": "q1", "wt": self.wt, "thread_id": tid, "mode": "answer", "state": "queued",
               "error": None, "_stop": False, "_done": threading.Event(), "_hub": self.hub}
        with mock.patch.object(runner, "_set_state") as st:
            runner._run(job)
        self.assertEqual(st.call_args.args[1], "failed")
        self.assertIn("is resolved; reopen it first", st.call_args.kwargs["error"])

    def test_max_turns_reads_as_a_sentence(self):
        self.assertIn("15-turn cap; nothing was posted", runner.FAIL_TEXT["error_max_turns"])

    def test_runs_pruned_to_last_20(self):
        os.makedirs(self.st.runs_dir)
        for n in range(1, 26):
            open(os.path.join(self.st.runs_dir, f"R-{n:04d}.jsonl"), "w").close()
        rid, _ = runner._new_run(self.st.runs_dir)
        self.assertEqual(rid, "R-0026")
        left = sorted(os.listdir(self.st.runs_dir))
        self.assertEqual(len(left), 20)
        self.assertEqual(left[0], "R-0007.jsonl")

    def test_child_env_drops_parent_session(self):
        env = runner.child_env({"PATH": "/bin", "CLAUDECODE": "1",
                                "CLAUDE_CODE_SESSION_ID": "parent", "CLAUDE_CONFIG_DIR": "/c"})
        self.assertEqual(env, {"PATH": "/bin", "CLAUDE_CONFIG_DIR": "/c", "VR_JOB": "1"})



if __name__ == "__main__":
    unittest.main()
