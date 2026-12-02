import http.client
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest

from vr import anchor, gitx, pin, server, store
from vr.tests.test_gitx import commit, git, make_repo, write


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.archive = tempfile.mkdtemp(prefix="vr-arch-")
        os.environ["VR_ARCHIVE_DIR"] = cls.archive
        os.environ["VR_BASE"] = "main"
        # Never start a real (paid) claude: an Ask here fails as "not found".
        cls._claude = os.environ.get("VR_CLAUDE")
        os.environ["VR_CLAUDE"] = os.path.join(cls.archive, "no-such-claude")
        cls.repo = make_repo({"a.go": "".join(f"line {i}\n" for i in range(1, 21)),
                              "dir/b.txt": "bee\n", "pnpm-lock.yaml": "lock: 1\n",
                              ".gitignore": "/project\n"})
        git(cls.repo, "checkout", "-q", "-b", "feat")
        commit(cls.repo, {"a.go": "".join(f"line {i}\n" for i in range(1, 21)).replace(
            "line 5\n", "line five\n"), "pnpm-lock.yaml": "lock: 2\n"}, "edit five")
        with open(os.path.join(cls.repo, "a.go")) as f:
            write(cls.repo, "a.go", "top\n" + f.read())
        write(cls.repo, "new.txt", "untracked\n")
        cls.ui = tempfile.mkdtemp(prefix="vr-ui-")
        write(cls.ui, "index.html", "<!doctype html><title>vr</title>")
        write(cls.ui, "app.js", "export const x = 1;\n")
        cls.srv = server.make_server("127.0.0.1", 0, repo=cls.repo, ui_dir=cls.ui, poll=0.1)
        cls.port = cls.srv.server_address[1]
        cls.th = threading.Thread(target=cls.srv.serve_forever, kwargs={"poll_interval": 0.05},
                                  daemon=True)
        cls.th.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()
        shutil.rmtree(cls.archive, ignore_errors=True)
        shutil.rmtree(cls.ui, ignore_errors=True)
        os.environ.pop("VR_BASE", None)
        if cls._claude is None:
            os.environ.pop("VR_CLAUDE", None)
        else:
            os.environ["VR_CLAUDE"] = cls._claude

    def req(self, method, path, body=None, headers=None, xvr=True):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = dict(headers or {})
        if xvr and method != "GET":
            h["X-VR"] = "1"
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        raw = r.read()
        c.close()
        ctype = r.getheader("Content-Type") or ""
        return r.status, (json.loads(raw) if "json" in ctype else raw), r

    def q(self, route, **kw):
        from urllib.parse import urlencode
        kw.setdefault("wt", self.repo)
        return f"{route}?{urlencode(kw)}"

    # --- guard ---
    def test_post_without_xvr_is_403_and_no_cors(self):
        st, body, r = self.req("POST", self.q("/api/threads"),
                               {"path": "a.go", "lines": [2, 2], "body": "x"}, xvr=False)
        self.assertEqual(st, 403)
        self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))
        bodies = [c["body"] for t in store.Store(self.repo).list() for c in t.get("comments", [])]
        self.assertNotIn("x", bodies)
        st, _, r = self.req("OPTIONS", "/api/threads", xvr=False,
                            headers={"Origin": "http://evil", "Access-Control-Request-Method": "POST"})
        self.assertEqual(st, 403)
        self.assertIsNone(r.getheader("Access-Control-Allow-Origin"))

    def test_unread_body_cannot_smuggle_a_request(self):
        # Regression: a 403 sent before reading the body left the body on the
        # keep-alive connection, where it was parsed as a second request.
        inner = json.dumps({"path": "a.go", "lines": [3, 3], "body": "smuggled"}).encode()
        smuggled = (f"POST {self.q('/api/threads')} HTTP/1.1\r\nHost: x\r\nX-VR: 1\r\n"
                    f"Content-Type: application/json\r\nContent-Length: {len(inner)}\r\n\r\n"
                    ).encode() + inner
        for path in (self.q("/api/threads"), "/static-nope", "/api/nope"):
            outer = (f"POST {path} HTTP/1.1\r\nHost: x\r\nContent-Type: text/plain\r\n"
                     f"Content-Length: {len(smuggled)}\r\n\r\n").encode() + smuggled
            with socket.create_connection(("127.0.0.1", self.port), timeout=5) as sk:
                sk.sendall(outer)
                data = b""
                while True:
                    chunk = sk.recv(65536)
                    if not chunk:
                        break
                    data += chunk
            self.assertEqual(data.count(b"HTTP/1.1 "), 1, data)
            self.assertIn(b"Connection: close", data)
        bodies = [c["body"] for t in store.Store(self.repo).list() for c in t.get("comments", [])]
        self.assertNotIn("smuggled", bodies)
        st, _, _ = self.req("POST", self.q("/api/threads"), xvr=True,
                            headers={"Transfer-Encoding": "chunked"})
        self.assertEqual(st, 400)

    def test_body_over_the_limit_names_it(self):
        # The UI words '... too long (limit 1 MB)' from this (api.js MAX_BODY).
        # Only the headers go out: the server answers from Content-Length
        # without reading (and closes), so a sent body could hit a closed pipe.
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        c.putrequest("POST", self.q("/api/threads"))
        for k, v in (("X-VR", "1"), ("Content-Type", "application/json"),
                     ("Content-Length", str(server.MAX_BODY + 1))):
            c.putheader(k, v)
        c.endheaders()
        r = c.getresponse()
        st, body = r.status, json.loads(r.read())
        c.close()
        self.assertEqual(st, 413)
        self.assertEqual(body["error"], "request too large (limit 1 MB)")
        self.assertEqual(body["limit"], server.MAX_BODY)

    def test_unknown_worktree_rejected(self):
        st, body, _ = self.req("GET", self.q("/api/log", wt="/tmp"))
        self.assertEqual(st, 400)

    # --- read routes ---
    def test_worktrees_and_log(self):
        st, body, _ = self.req("GET", "/api/worktrees")
        self.assertEqual(st, 200)
        self.assertEqual(body["worktrees"][0]["branch"], "feat")
        self.assertEqual(body["worktrees"][0]["key"], "feat")
        st, body, _ = self.req("GET", self.q("/api/log"))
        self.assertEqual([c["subject"] for c in body["commits"]], ["edit five"])

    def test_diff_worktree_shape(self):
        st, d, _ = self.req("GET", self.q("/api/diff"))
        self.assertEqual(st, 200)
        self.assertEqual(d["base"], gitx.merge_base(self.repo))
        self.assertEqual(gitx.run(self.repo, ["cat-file", "-t", d["target"]]).strip(), "tree")
        files = {f["path"]: f for f in d["files"]}
        self.assertEqual(set(files), {"a.go", "new.txt", "pnpm-lock.yaml"})
        self.assertEqual(files["new.txt"]["status"], "added")
        self.assertEqual((files["a.go"]["additions"], files["a.go"]["deletions"]), (2, 1))
        self.assertTrue(files["pnpm-lock.yaml"]["large"])
        # a large file still gets a hash (the UI keys viewed state on it)
        self.assertIsNotNone(files["pnpm-lock.yaml"]["hash"])
        self.assertIsNotNone(files["a.go"]["hash"])
        self.assertIn("diff --git a/a.go b/a.go", d["patch"])
        self.assertIn("+line five", d["patch"])
        self.assertNotIn("pnpm-lock", d["patch"])
        for k in ("path", "oldPath", "status", "additions", "deletions", "large"):
            self.assertIn(k, files["a.go"])
        # the new side's length, for expandable (modified/renamed) files only
        self.assertEqual(files["a.go"]["newLines"], 21)
        self.assertIsNone(files["new.txt"]["newLines"])
        # one large file on request
        st, d1, _ = self.req("GET", self.q("/api/diff", path="pnpm-lock.yaml"))
        self.assertIn("+lock: 2", d1["patch"])
        self.assertEqual([f["path"] for f in d1["files"]], ["pnpm-lock.yaml"])

    def test_diff_modes(self):
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head"))
        self.assertEqual(d["target"], gitx.head(self.repo))
        self.assertNotIn("new.txt", d["patch"])
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", to="HEAD"))
        self.assertEqual(d["base"], gitx.rev_parse(self.repo, "HEAD~1"))
        self.assertEqual(sorted(f["path"] for f in d["files"]), ["a.go", "pnpm-lock.yaml"])
        # The selection comes back as full shas; a bare commits mode is HEAD.
        head = gitx.head(self.repo)
        self.assertEqual((d["from"], d["to"]), (head, head))
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": head[:7]}))
        self.assertEqual((st, d["from"], d["to"]), (200, head, head))
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits"))
        self.assertEqual((d["from"], d["to"], d["target"]), (head, head, head))
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head"))
        self.assertNotIn("from", d)
        st, d, _ = self.req("GET", self.q("/api/diff", mode="since"))
        self.assertEqual(st, 404)
        tree = gitx.snapshot(self.repo)
        self.srv.app.hub.set_since(self.repo, tree)
        st, d, _ = self.req("GET", self.q("/api/diff", mode="since"))
        self.assertEqual((st, d["base"], d["files"]), (200, tree, []))
        st, d, _ = self.req("GET", self.q("/api/diff", mode="bogus"))
        self.assertEqual(st, 400)

    def test_file(self):
        st, d, _ = self.req("GET", self.q("/api/file", rev="worktree", path="a.go"))
        self.assertTrue(d["text"].startswith("top\n"))
        st, d, _ = self.req("GET", self.q("/api/file", rev="HEAD", path="a.go"))
        self.assertTrue(d["text"].startswith("line 1\n"))
        st, d, _ = self.req("GET", self.q("/api/file", rev="HEAD", path="nope"))
        self.assertEqual(st, 404)

    # --- threads ---
    def test_thread_lifecycle_with_derived_state(self):
        st, th, _ = self.req("POST", self.q("/api/threads"),
                             {"path": "a.go", "side": "new", "lines": [6, 7], "body": "why??"})
        self.assertEqual(st, 201, th)
        tid = th["id"]
        self.assertEqual(th["snippet"], ["line five", "line 6"])
        # a.go is dirty ("top" above), but not these lines: they are
        # captured from HEAD, in its numbering, and have moved since.
        self.assertEqual((th["dirty"], th["lines"]), (False, [5, 6]))
        self.assertEqual((th["anchor"]["state"], th["anchor"]["lines"]), ("moved", [6, 7]))
        self.assertEqual(th["comments"][0]["author"], "user")
        self.assertEqual(th["intent"], "question")
        _, d, _ = self.req("GET", self.q("/api/diff"))
        st, lst, _ = self.req("GET", self.q("/api/threads", target=d["target"], base=d["base"]))
        one = [t for t in lst["threads"] if t["id"] == tid][0]
        self.assertEqual(lst["target"], d["target"])
        self.assertEqual(one["anchor"]["state"], "moved")
        self.assertFalse(one["changedSinceComment"])  # same text, shifted lines
        # against HEAD (no "top" line) the anchor is where it was written
        st, lst, _ = self.req("GET", self.q("/api/threads", target="HEAD"))
        one = [t for t in lst["threads"] if t["id"] == tid][0]
        self.assertEqual((one["anchor"]["state"], one["anchor"]["lines"]), ("current", [5, 6]))

        st, th, _ = self.req("POST", f"/api/threads/{tid}/reply", {"wt": self.repo, "body": "ok"})
        self.assertEqual((st, th["comments"][-1]["body"]), (200, "ok"))
        st, th, _ = self.req("POST", self.q(f"/api/threads/{tid}/sent"), {})
        self.assertTrue(th["sent"])
        st, th, _ = self.req("POST", self.q(f"/api/threads/{tid}/resolve"),
                             {"kind": "answered", "body": "done"})
        self.assertEqual((th["status"], th["resolution"]["by"], th["resolution"]["kind"]),
                         ("resolved", "user", "answered"))
        st, th, _ = self.req("POST", self.q(f"/api/threads/{tid}/reopen"), {})
        self.assertEqual(th["status"], "open")
        st, th, _ = self.req("POST", self.q(f"/api/threads/{tid}/resolve"), {"kind": "nope"})
        self.assertEqual(st, 400)
        st, th, _ = self.req("POST", self.q("/api/threads/T-999/reply"), {"body": "x"})
        self.assertEqual(st, 404)

    def test_create_on_old_side_and_commit_rev(self):
        st, th, _ = self.req("POST", self.q("/api/threads"),
                             {"path": "a.go", "side": "old", "lines": [5, 5], "body": "old"})
        self.assertEqual((st, th["snippet"], th["anchor"]["state"]), (201, ["line 5"], "current"))
        head = gitx.head(self.repo)
        st, th, _ = self.req("POST", self.q("/api/threads", target=head),
                             {"path": "a.go", "lines": [5, 5], "body": "at HEAD", "rev": head})
        self.assertEqual(st, 201, th)
        self.assertEqual((th["snippet"], th["commit"]), (["line five"], head))
        self.assertEqual(th["anchor"]["state"], "current")
        st, lst, _ = self.req("GET", self.q("/api/threads"))  # worktree: shifted by "top"
        one = [t for t in lst["threads"] if t["id"] == th["id"]][0]
        self.assertEqual((one["anchor"]["state"], one["anchor"]["lines"]), ("moved", [6, 6]))

    def test_uncommitted_lines_are_not_outdated_in_a_commit_view(self):
        st, th, _ = self.req("POST", self.q("/api/threads"),
                             {"path": "a.go", "lines": [1, 1], "body": "on the dirty top line"})
        self.assertEqual(st, 201, th)
        self.assertTrue(th["dirty"])
        mine = lambda lst: [t for t in lst["threads"] if t["id"] == th["id"]][0]
        _, lst, _ = self.req("GET", self.q("/api/threads"))
        self.assertEqual(mine(lst)["anchor"]["state"], "current")
        _, lst, _ = self.req("GET", self.q("/api/threads", target="HEAD"))
        one = mine(lst)
        self.assertEqual((one["anchor"]["state"], one["anchor"]["lines"]), ("uncommitted", None))
        self.assertFalse(one["changedSinceComment"])
        self.assertEqual(one["pin"]["pin"], "pinned")  # the pin judges the live code

    def test_bad_create(self):
        for b in ({"lines": [1, 1], "body": "x"}, {"path": "a.go", "lines": "1", "body": "x"},
                  {"path": "a.go", "lines": [1, 1], "body": " "},
                  {"path": "a.go", "lines": [99, 99], "body": "x"}):
            st, d, _ = self.req("POST", self.q("/api/threads"), b)
            self.assertEqual(st, 400, (b, d))

    def test_ask_without_runner_and_jobs(self):
        st, th, _ = self.req("POST", self.q("/api/threads"),
                             {"path": "dir/b.txt", "lines": [1, 1], "body": "q?"})
        st, d, _ = self.req("POST", self.q(f"/api/threads/{th['id']}/ask"), {"mode": "answer"})
        if self.srv.app.runner() is None:
            self.assertEqual(st, 501)
        st, d, _ = self.req("POST", self.q(f"/api/threads/{th['id']}/ask"), {"mode": "x"})
        self.assertEqual(st, 400)
        self.srv.app.hub.publish({"type": "job", "job": {"id": "J1", "state": "done"}})
        st, d, _ = self.req("GET", "/api/jobs")
        self.assertEqual(st, 200)
        self.assertIn("jobs", d)

    # --- SSE ---
    def test_sse_emits_on_thread_file_and_hub(self):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        from urllib.parse import quote
        s.sendall(f"GET /api/events?wt={quote(self.repo)} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
        buf = b""

        def read_until(pred, deadline=5):
            nonlocal buf
            end = time.monotonic() + deadline
            while time.monotonic() < end:
                evs = [json.loads(l[6:]) for l in buf.decode().splitlines() if l.startswith("data: ")]
                hit = [e for e in evs if pred(e)]
                if hit:
                    return hit[0]
                try:
                    chunk = s.recv(4096)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
            self.fail(f"no matching event in {buf!r}")

        try:
            hello = read_until(lambda e: e["type"] == "hello")
            self.assertIn(b"text/event-stream", buf)
            # the opening event states the since-Claude tree (null after a restart)
            self.assertEqual(hello["since"], self.srv.app.hub.get_since(self.repo))
            # a write made outside the server (CLI path) is seen by the stat watch
            store.Store(self.repo).apply(
                {"op": "create", "path": "dir/b.txt", "lines": [1, 1], "body": "hi"}, "claude")
            read_until(lambda e: e == {"type": "changed", "what": "threads", "wt": self.repo})
            # A job's state changes reach every worktree's stream (one runner
            # queue); its text deltas and other events stay with their worktree.
            self.srv.app.hub.publish({"type": "since", "wt": "/elsewhere", "tree": "T8"})
            self.srv.app.hub.publish({"type": "job", "wt": "/elsewhere", "job_id": "J8", "text_delta": "D8"})
            self.srv.app.hub.publish({"type": "job", "wt": "/elsewhere", "job": {"id": "J8"}})
            self.srv.app.hub.publish({"type": "job", "wt": self.repo, "job_id": "J9", "text_delta": "D9"})
            self.srv.app.hub.publish({"type": "job", "wt": self.repo, "job": {"id": "J9"}})
            read_until(lambda e: e.get("job", {}).get("id") == "J9")
            self.assertIn(b"J8", buf)
            self.assertIn(b"D9", buf)
            self.assertNotIn(b"T8", buf)
            self.assertNotIn(b"D8", buf)
            # git change: index touched
            os.utime(gitx.git_path(self.repo, "index"))
            read_until(lambda e: e.get("what") == "git")
        finally:
            s.close()

    def test_sse_quiet_stream_sends_ping_events(self):
        # A ping is an event (not an SSE comment), so the page's watchdog
        # hears a quiet but live server.
        from unittest import mock
        from urllib.parse import quote
        with mock.patch.object(server, "HEARTBEAT", 0.2):
            s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
            try:
                s.sendall(f"GET /api/events?wt={quote(self.repo)} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
                buf, end = b"", time.monotonic() + 5
                while b'{"type": "ping"}' not in buf and time.monotonic() < end:
                    buf += s.recv(4096)
                self.assertIn(b'data: {"type": "ping"}', buf)
                self.assertNotIn(b": ping", buf)
            finally:
                s.close()

    def test_send_open_skips_threads_waiting_on_user(self):
        st_ = store.Store(self.repo)
        mine = st_.apply({"op": "create", "path": "dir/b.txt", "lines": [1, 1],
                          "body": "please change"}, "user")
        st_.apply({"op": "comment", "thread": mine["id"], "body": "done?"}, "claude")
        theirs = st_.apply({"op": "create", "path": "dir/b.txt", "lines": [1, 1],
                            "body": "and this"}, "user")
        st, body, _ = self.req("POST", "/api/threads/send-open", {"wt": self.repo})
        self.assertEqual(st, 200)
        self.assertIn(theirs["id"], body["sent"])
        self.assertNotIn(mine["id"], body["sent"])
        after = st_.get(mine["id"])
        self.assertFalse(after["sent"])
        self.assertEqual(after["waitingOn"], "user")

    def test_repeated_send_and_resolve_are_409(self):
        # Regression: a double click sent twice and resolved twice (last kind won).
        st_ = store.Store(self.repo)
        tid = st_.apply({"op": "create", "path": "dir/b.txt", "lines": [1, 1],
                         "body": "repeat me"}, "user")["id"]
        results = []
        ts = [threading.Thread(target=lambda: results.append(
            self.req("POST", "/api/threads/send-open", {"wt": self.repo})[1]["sent"]))
            for _ in range(4)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        self.assertEqual(sum(r.count(tid) for r in results), 1)
        evs = [c for c in st_.get(tid)["comments"] if "sent" in c["events"]]
        self.assertEqual(len(evs), 1)
        st, body, _ = self.req("POST", f"/api/threads/{tid}/sent", {"wt": self.repo})
        self.assertEqual((st, body["error"]), (409, f"{tid} is already sent"))
        st, _, _ = self.req("POST", f"/api/threads/{tid}/resolve", {"wt": self.repo, "kind": "answered"})
        self.assertEqual(st, 200)
        st, body, _ = self.req("POST", f"/api/threads/{tid}/resolve", {"wt": self.repo, "kind": "wontfix"})
        self.assertEqual((st, body["error"]), (409, f"{tid} is already resolved"))
        self.assertEqual(st_.get(tid)["resolution"]["kind"], "answered")
        st, _, _ = self.req("POST", f"/api/threads/{tid}/reopen", {"wt": self.repo})
        st2, body, _ = self.req("POST", f"/api/threads/{tid}/reopen", {"wt": self.repo})
        self.assertEqual((st, st2, body["error"]), (200, 409, f"{tid} is already open"))

    def test_discard_needs_an_unpinned_thread_and_reply_waits_for_a_run(self):
        st_ = store.Store(self.repo)
        _, th, _ = self.req("POST", self.q("/api/threads"),
                            {"path": "dir/b.txt", "lines": [1, 1], "body": "keep me"})
        tid = th["id"]
        self.assertEqual(th["pin"]["pin"], "pinned")
        for route, body in (("discard", {}), ("resolve", {"kind": "discarded"})):
            st, d, _ = self.req("POST", f"/api/threads/{tid}/{route}", dict(body, wt=self.repo))
            self.assertEqual((st, d["error"]), (409, f"{tid} is pinned to its code: resolve it instead of clearing it"))
        self.assertEqual(st_.get(tid)["status"], "open")
        # While a run reads the thread, a reply would be one Claude never sees.
        from vr import runner
        saved = runner.running_job
        runner.running_job = lambda wt, t, queued=False: {"id": "J9", "state": "running"} if t == tid else None
        try:
            st, d, _ = self.req("POST", f"/api/threads/{tid}/reply", {"wt": self.repo, "body": "hi"})
            self.assertEqual((st, d["error"], d["job"]),
                             (409, f"Claude is answering {tid}; reply when the run ends", "J9"))
            # Nor can it be closed or handed off: the run would answer a closed thread.
            for route, verb in (("resolve", "resolve it"), ("discard", "clear it"), ("sent", "send it")):
                st, d, _ = self.req("POST", f"/api/threads/{tid}/{route}", {"wt": self.repo})
                self.assertEqual((st, d["error"]), (409, f"Claude is answering {tid}; {verb} when the run ends"))
            st, d, _ = self.req("POST", "/api/threads/send-open", {"wt": self.repo})
            self.assertNotIn(tid, d["sent"])
        finally:
            runner.running_job = saved
        # A queued run holds back closing it, not a reply (the run reads it later).
        # The refusal names what the run does: its mode, running or queued.
        runner.running_job = lambda wt, t, queued=False: (
            {"id": "J8", "state": "queued", "mode": "fix"} if t == tid and queued else None)
        try:
            st, d, _ = self.req("POST", f"/api/threads/{tid}/resolve", {"wt": self.repo})
            self.assertEqual((st, d["error"]), (409, f"Claude is about to fix {tid}; resolve it when the run ends"))
        finally:
            runner.running_job = saved
        self.assertEqual(st_.get(tid)["status"], "open")
        st, _, _ = self.req("POST", f"/api/threads/{tid}/reply", {"wt": self.repo, "body": "hi"})
        self.assertEqual(st, 200)

    def _thread(self, tid):
        _, d, _ = self.req("GET", self.q("/api/threads"))
        return next(t for t in d["threads"] if t["id"] == tid)

    def test_can_says_why_not_for_each_action(self):
        from vr import runner
        _, th, _ = self.req("POST", self.q("/api/threads"),
                            {"path": "dir/b.txt", "lines": [1, 1], "body": "Rename this."})
        tid = th["id"]
        self.assertEqual(set(th["can"]), set(server.ACTIONS))  # write routes return it too
        can = self._thread(tid)["can"]
        for a in ("reply", "resolve", "send", "repin", "answer", "fix"):
            self.assertIsNone(can[a], a)
        self.assertIn("pinned to its code", can["discard"])
        self.assertIn("verify is for outdated threads", can["verify"])
        self.assertIn("triage is for orphan and lost threads", can["triage"])
        # A queued run holds closing and sending, not a reply; can names the run.
        saved = runner.running_job
        runner.running_job = lambda wt, t, queued=False: (
            {"id": "J7", "state": "queued", "mode": "fix"} if t == tid and queued else None)
        try:
            can = self._thread(tid)["can"]
        finally:
            runner.running_job = saved
        self.assertIsNone(can["reply"])
        self.assertEqual(can["resolve"], f"Claude is about to fix {tid}; resolve it when the run ends")
        self.assertEqual(can["send"], f"Claude is about to fix {tid}; send it when the run ends")
        self.assertEqual(can["answer"], f"a job for {tid} is already queued (J7)")
        # Resolved: a reply still goes in; nothing else that closes or asks.
        self.req("POST", f"/api/threads/{tid}/resolve", {"wt": self.repo})
        can = self._thread(tid)["can"]
        self.assertIsNone(can["reply"])
        self.assertEqual(can["resolve"], f"{tid} is already resolved")
        self.assertEqual(can["discard"], f"{tid} is already resolved")
        self.assertEqual(can["send"], f"{tid} is resolved")
        self.assertEqual(can["fix"], f"{tid} is resolved; reopen it first")
        # The route and can agree: what can refuses is a 409 with that reason.
        st, d, _ = self.req("POST", f"/api/threads/{tid}/sent", {"wt": self.repo})
        self.assertEqual((st, d["error"]), (409, can["send"]))

    def test_refusals_are_409_with_their_data(self):
        from unittest import mock
        from vr import runner
        _, th, _ = self.req("POST", self.q("/api/threads"),
                            {"path": "dir/b.txt", "lines": [1, 1], "body": "Rename this."})
        tid = th["id"]
        held = "a merge is in progress, so pin states are provisional until it is finished or aborted"
        with mock.patch.object(pin, "why_held", return_value=held):
            self.assertEqual(self._thread(tid)["can"]["repin"], f"{tid} not repinned: {held}")
            st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": [1, 1]})
            self.assertEqual((st, d["error"]), (409, f"{tid} not repinned: {held}"))
            st, d, _ = self.req("POST", "/api/threads/repin-auto", {"wt": self.repo})
            self.assertEqual((st, d["error"]), (409, f"Nothing repinned: {held}"))
        st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": [99, 99]})
        self.assertEqual(st, 409)  # nowhere to put it (past the end of the file)
        self.assertIn("past the end", d["error"])
        st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": "x"})
        self.assertEqual(st, 400)
        # runner refusals: why_not_ask, and the dirty guard (the one with force)
        st, d, _ = self.req("POST", self.q(f"/api/threads/{tid}/ask"), {"mode": "verify"})
        self.assertEqual((st, "force" in d), (409, False))
        self.assertIn("verify is for outdated threads", d["error"])
        with mock.patch.object(runner, "dirty_reason", return_value="dir/b.txt has uncommitted changes"):
            st, d, _ = self.req("POST", self.q(f"/api/threads/{tid}/ask"), {"mode": "fix"})
        self.assertEqual((st, d["error"], d["force"]), (409, "dir/b.txt has uncommitted changes", True))
        self.assertFalse([j for j in runner.list_jobs() if j["thread_id"] == tid and j["wt"] == self.repo])

    # --- static ---
    def test_static(self):
        st, body, r = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertTrue(r.getheader("Content-Type").startswith("text/html"))
        self.assertIn(b"<title>vr</title>", body)
        st, body, r = self.req("GET", "/app.js")
        self.assertTrue(r.getheader("Content-Type").startswith("text/javascript"))
        st, _, _ = self.req("GET", "/../../etc/passwd")
        self.assertEqual(st, 404)
        st, _, _ = self.req("GET", "/%2e%2e/%2e%2e/etc/passwd")
        self.assertEqual(st, 404)
        st, _, _ = self.req("POST", "/", {}, xvr=True)
        self.assertEqual(st, 405)


if __name__ == "__main__":
    unittest.main()


class DiffEdgeTest(unittest.TestCase):
    """build_diff / diff_range / pick_wt on a type change, a large file,
    commit ranges and a deleted worktree (no HTTP needed)."""

    def setUp(self):
        self._base = os.environ.get("VR_BASE")
        os.environ["VR_BASE"] = "main"
        self.repo = make_repo({"run": "#!/bin/sh\necho a\necho b\n", "x.txt": "x\n"})
        git(self.repo, "checkout", "-q", "-b", "feat")
        os.remove(os.path.join(self.repo, "run"))
        os.symlink("x.txt", os.path.join(self.repo, "run"))
        write(self.repo, "big.ts", "export const v = 1;\n" * 25000)  # > LARGE_PATCH
        git(self.repo, "add", "-A")
        git(self.repo, "commit", "-q", "-m", "c1")
        self.c1 = gitx.head(self.repo)
        self.c2 = commit(self.repo, {"x.txt": "y\n"}, "c2")
        self.app = server.App(repo=self.repo)

    def tearDown(self):
        if self._base is None:
            os.environ.pop("VR_BASE", None)
        else:
            os.environ["VR_BASE"] = self._base

    def test_type_change_is_one_file_with_both_halves(self):
        base, target = server.diff_range(self.app, self.repo, "head")
        d = server.build_diff(self.repo, base, target)
        files = {f["path"]: f for f in d["files"]}
        self.assertEqual(files["run"]["status"], "type-changed")
        # chunks paired with files: every file has its own hash ...
        self.assertTrue(all(f["hash"] for f in d["files"]), d["files"])
        # ... so the size check runs, and both halves of `run` stay
        self.assertTrue(files["big.ts"]["large"])
        self.assertNotIn("big.ts", d["patch"])
        self.assertIn("-echo a", d["patch"])
        self.assertIn("+x.txt", d["patch"])
        self.assertEqual(len(server._split_patch(d["patch"])), 2)  # run, x.txt
        one = server.build_diff(self.repo, base, target, path="run")
        self.assertEqual(one["files"][0]["hash"], files["run"]["hash"])

    def test_commit_range_is_ordered_and_errors_name_the_parameter(self):
        fwd = server.diff_range(self.app, self.repo, "commits", self.c1, self.c2)
        rev = server.diff_range(self.app, self.repo, "commits", self.c2, self.c1)
        self.assertEqual(fwd, rev)
        self.assertEqual(fwd[0], gitx.rev_parse(self.repo, self.c1 + "^"))
        with self.assertRaisesRegex(server.ApiError, r"unknown commit 'deadbeef' \(from\)"):
            server.diff_range(self.app, self.repo, "commits", "deadbeef")
        with self.assertRaisesRegex(server.ApiError, r"unknown commit 'deadbeef' \(to\)"):
            server.diff_range(self.app, self.repo, "commits", self.c1, "deadbeef")
        one = server.diff_range(self.app, self.repo, "commits", self.c1)
        self.assertEqual(one, (gitx.rev_parse(self.repo, self.c1 + "^"), self.c1))

    def test_commits_must_be_on_the_branch(self):
        main = gitx.rev_parse(self.repo, "main")  # the merge-base: main's, not the branch's
        amended = gitx.run(self.repo, ["commit-tree", "-p", self.c1, "-m", "old",
                                       self.c2 + "^{tree}"]).strip()  # off the branch
        for frm, to, msg in ((main, self.c2, f"commit {main[:7]} is not on feat"),
                             (self.c1, amended, f"commit {amended[:7]} is not on feat"),
                             ("main", None, rf"commit {main[:7]} \(main\) is not on feat")):
            with self.assertRaisesRegex(server.ApiError, msg) as cm:
                server.commit_range(self.repo, frm, to)
            self.assertEqual(cm.exception.code, 400)
        # a tree is not a commit
        with self.assertRaisesRegex(server.ApiError, "unknown commit"):
            server.commit_range(self.repo, self.c2 + "^{tree}")
        # threads too: not on a commit off the branch, nor against a foreign base
        with self.assertRaisesRegex(server.ApiError, "is not on feat"):
            server.capture_for(self.repo, "x.txt", [1, 1], "new", rev=amended)
        with self.assertRaisesRegex(server.ApiError, "is not on feat"):
            server.capture_for(self.repo, "x.txt", [1, 1], "old", base=amended)
        self.assertEqual(server.capture_for(self.repo, "x.txt", [1, 1], "new", rev=self.c1)["commit"], self.c1)
        # a branch with no commits of its own has no bare commits view
        wt2 = self.repo + "-empty"
        git(self.repo, "worktree", "add", "-q", "-b", "empty", wt2, "main")
        try:
            with self.assertRaisesRegex(server.ApiError, "no commits on empty since main"):
                server.commit_range(wt2)
        finally:
            shutil.rmtree(wt2, ignore_errors=True)

    def test_deleted_worktree_is_410(self):
        wt2 = self.repo + "-wt2"
        git(self.repo, "worktree", "add", "-q", "-b", "other", wt2)
        self.assertEqual(self.app.pick_wt(wt2), wt2)
        shutil.rmtree(wt2)
        with self.assertRaises(server.ApiError) as cm:
            self.app.pick_wt(wt2)
        self.assertEqual(cm.exception.code, 410)
        self.assertIn("no longer exists", cm.exception.msg)

    def test_base_found(self):
        self.assertTrue(gitx.base_found(self.repo))
        os.environ["VR_BASE"] = "does-not-exist"
        self.assertFalse(gitx.base_found(self.repo))
        # the merge-base falls back to the root commit
        self.assertEqual(gitx.merge_base(self.repo), gitx.rev_parse(self.repo, "main"))


class RepoStateTest(unittest.TestCase):
    """A merge or rebase stopped at a conflict: repo_state names it, the
    worktree view marks the conflicted file, and pin actions wait."""

    def setUp(self):
        self._base = os.environ.get("VR_BASE")
        os.environ["VR_BASE"] = "main"
        self.repo = make_repo({"a.go": "one\ntwo\nthree\n", "b.go": "b\n", ".gitignore": "/project\n"})
        git(self.repo, "checkout", "-q", "-b", "feat")
        commit(self.repo, {"a.go": "one\nTWO feat\nthree\n"}, "feat")
        git(self.repo, "checkout", "-q", "main")
        commit(self.repo, {"a.go": "one\nTWO main\nthree\n", "c.go": "c\n"}, "main")
        git(self.repo, "checkout", "-q", "feat")
        self.st = store.Store(self.repo)
        self.th = self.st.apply({"op": "create", "anchor": anchor.capture(self.repo, "b.go", [1, 1]),
                                 "body": "Rename this."}, "user")

    def tearDown(self):
        if self._base is None:
            os.environ.pop("VR_BASE", None)
        else:
            os.environ["VR_BASE"] = self._base

    def conflict(self, *args):
        with self.assertRaises(subprocess.CalledProcessError):
            git(self.repo, *args)

    def test_merge_in_progress(self):
        self.assertIsNone(gitx.repo_state(self.repo))
        self.assertEqual(pin.why_held(self.repo), "")
        self.conflict("merge", "-q", "main")
        rs = gitx.repo_state(self.repo)
        self.assertEqual(rs, {"op": "merge", "branch": None, "unmerged": ["a.go"]})
        app = server.App(repo=self.repo)
        base, target = server.diff_range(app, self.repo, "worktree")
        d = server.build_diff(self.repo, base, target)
        server._mark_unmerged(d["files"], rs["unmerged"])
        status = {f["path"]: f["status"] for f in d["files"]}
        self.assertEqual(status["a.go"], "unmerged")
        self.assertEqual(status["c.go"], "added")  # what the merge brings in
        held = "a merge is in progress, so pin states are provisional until it is finished or aborted"
        self.assertEqual(pin.why_held(self.repo), held)
        with self.assertRaisesRegex(store.StateError, "Nothing repinned: a merge is in progress"):
            pin.auto_repin(self.st)
        with self.assertRaisesRegex(store.StateError, "not repinned: a merge is in progress"):
            pin.repin(self.st, self.st.get(self.th["id"]), "user", lines=[1, 1])
        self.assertEqual(pin.why_not_discard(self.repo, self.st.get(self.th["id"])), "Not cleared: " + held)
        from vr import runner
        self.assertIn(held, runner.why_not_ask(self.repo, self.st.get(self.th["id"]), "triage"))
        self.assertEqual(runner.why_not_ask(self.repo, self.st.get(self.th["id"]), "answer"), "")
        git(self.repo, "merge", "--abort")
        self.assertIsNone(gitx.repo_state(self.repo))

    def test_rebase_in_progress_keeps_the_branch(self):
        self.conflict("rebase", "main")
        rs = gitx.repo_state(self.repo)
        self.assertEqual((rs["op"], rs["branch"], rs["unmerged"]), ("rebase", "feat", ["a.go"]))
        self.assertEqual(store.review_key(self.repo), "feat")  # threads stay listed
        self.assertIn("a rebase is in progress", pin.why_held(self.repo))
        git(self.repo, "rebase", "--abort")
        self.assertIsNone(gitx.repo_state(self.repo))

    def test_other_branches_reviews_are_listed(self):
        self.assertEqual(self.st.other_reviews(), [])
        git(self.repo, "checkout", "-q", "-b", "feature/other", "main")
        st = store.Store(self.repo)
        self.assertEqual(st.key, "feature__other")
        self.assertEqual(st.list(), [])
        self.assertEqual(st.other_reviews(), [{"key": "feat", "branch": "feat", "threads": 1}])

    def test_home_is_the_default_worktree(self):
        wt2 = self.repo + "-home"
        git(self.repo, "worktree", "add", "-q", "-b", "home", wt2, "main")
        try:
            self.assertEqual(server.App(repo=self.repo).pick_wt(None), self.repo)
            app = server.App(repo=self.repo, home=wt2 + "/")
            self.assertEqual(app.pick_wt(None), wt2)
            shutil.rmtree(wt2)  # gone: no home to fall back to
            self.assertIsNone(app.home_wt(app.worktrees(fresh=True)))
            self.assertEqual(app.pick_wt(None), self.repo)
        finally:
            shutil.rmtree(wt2, ignore_errors=True)


class ClearLostTest(unittest.TestCase):
    """POST /api/threads/clear-lost: one request clears every lost thread
    the discard rule allows, and nothing else."""

    def setUp(self):
        self._env = {k: os.environ.get(k) for k in ("VR_BASE", "VR_ARCHIVE_DIR")}
        os.environ["VR_BASE"] = "main"
        os.environ["VR_ARCHIVE_DIR"] = tempfile.mkdtemp(prefix="vr-arch-")
        self.repo = make_repo({"keep.go": "k1\nk2\n", ".gitignore": "/project\n"})
        git(self.repo, "checkout", "-q", "-b", "feat")
        commit(self.repo, {"a.go": "one\ntwo\nthree\n", "b.go": "uno\ndos\n"}, "feat")
        st = store.Store(self.repo)
        new = lambda path, n: st.apply({"op": "create", "anchor": anchor.capture(self.repo, path, [n, n]),
                                        "body": "Look."}, "user")["id"]
        self.lost, self.lost_busy = new("a.go", 1), new("a.go", 2)
        self.orphan = new("b.go", 1)
        # Amend: the feat commit leaves history; a.go's code is gone, b.go's is not.
        write(self.repo, "a.go", "rewritten\n")
        git(self.repo, "commit", "-q", "-a", "--amend", "-m", "feat 2")
        self.pinned = new("keep.go", 1)
        self.srv = server.make_server("127.0.0.1", 0, repo=self.repo, ui_dir=self.repo, poll=0.1)
        threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def post(self, path, body):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_address[1], timeout=10)
        c.request("POST", path, body=json.dumps(body).encode(),
                  headers={"X-VR": "1", "Content-Type": "application/json"})
        r = c.getresponse()
        d = json.loads(r.read())
        c.close()
        return r.status, d

    def test_clears_only_lost_threads_without_a_run(self):
        from unittest import mock
        from vr import runner
        st = store.Store(self.repo)
        pins = {t["id"]: pin.pin_of(self.repo, t) for t in st.list()}
        self.assertEqual(pins, {self.lost: "lost", self.lost_busy: "lost",
                                self.orphan: "orphan", self.pinned: "pinned"})
        held = "a merge is in progress, so pin states are provisional until it is finished or aborted"
        with mock.patch.object(pin, "why_held", return_value=held):
            self.assertEqual(self.post("/api/threads/clear-lost", {"wt": self.repo}),
                             (409, {"error": f"Nothing cleared: {held}"}))
        busy = lambda wt, t, queued=False: {"id": "J1", "state": "queued", "mode": "triage"} \
            if t == self.lost_busy and queued else None
        with mock.patch.object(runner, "running_job", busy):
            self.assertEqual(self.post("/api/threads/clear-lost", {"wt": self.repo}),
                             (200, {"cleared": [self.lost]}))
        th = st.get(self.lost)
        self.assertEqual((th["status"], th["resolution"]["kind"]), ("resolved", "discarded"))
        self.assertEqual([t["status"] for t in map(st.get, (self.lost_busy, self.orphan, self.pinned))],
                         ["open"] * 3)
        # Repeated: nothing left but the one the run held back, now free.
        self.assertEqual(self.post("/api/threads/clear-lost", {"wt": self.repo}),
                         (200, {"cleared": [self.lost_busy]}))
        self.assertEqual(self.post("/api/threads/clear-lost", {"wt": self.repo}), (200, {"cleared": []}))
