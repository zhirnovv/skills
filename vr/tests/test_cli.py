import contextlib
import http.server
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock

from vr import cli, store
from vr.tests.test_gitx import commit, git, make_repo, write, _TEMPS

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SHIM = os.path.join(ROOT, "bin", "vr")

SRC = "".join(f"line {i}\n" for i in range(1, 31))


def free_port(start=4801, stop=4900):
    for p in range(start, stop):
        with socket.socket() as s:
            try:
                s.bind(("127.0.0.1", p))
                return p
            except OSError:
                continue
    raise RuntimeError("no free port")


class CliBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="vr-cli-")
        _TEMPS.append(self.tmp)
        self.env = mock.patch.dict(os.environ, {
            "VR_ARCHIVE_DIR": os.path.join(self.tmp, "archive"),
            "VR_STATE_DIR": os.path.join(self.tmp, "state"),
            "VERSE_HOSTNAME": "verse.test",
        })
        self.env.start()
        for k in ("CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "VR_PORT", "VR_BASE"):
            os.environ.pop(k, None)
        self.addCleanup(self.env.stop)
        self.wt = make_repo({"src/a.go": SRC, "b.txt": "bee\n"})
        store_ = store.Store(self.wt)
        self.threads_dir = store_.threads_dir

    def vr(self, *argv, stdin=None, rc=0):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                mock.patch("sys.stdin", io.StringIO(stdin or "")):
            code = cli.main(list(argv))
        self.assertEqual(code, rc, f"vr {argv}: rc={code}\nstdout={out.getvalue()}\nstderr={err.getvalue()}")
        return out.getvalue(), err.getvalue()

    def vrj(self, *argv, **kw):
        out, _ = self.vr("--json", *argv, **kw)
        return json.loads(out)


class WriteVerbsTest(CliBase):
    def test_comment_reply_resolve_reopen_cycle(self):
        th = self.vrj("--wt", self.wt, "comment", "--path", "src/a.go", "--lines", "5-6",
                      "--body", "Why is this here?")
        self.assertEqual(th["id"], "T-001")
        self.assertEqual(th["lines"], [5, 6])
        self.assertEqual(th["snippet"], ["line 5", "line 6"])
        self.assertEqual(th["comments"][0]["author"], "user")
        self.assertEqual(th["intent"], "question")
        self.assertEqual(th["waitingOn"], "claude")

        th = self.vrj("--wt", self.wt, "--as", "claude", "reply", "T-1", "--body", "-",
                      stdin="Because of X.\n## c9 · fake · 2026-01-01T00:00:00Z\n")
        self.assertEqual(th["comments"][1]["author"], "claude")
        self.assertIn("## c9 · fake", th["comments"][1]["body"])
        self.assertEqual(len(th["comments"]), 2)
        self.assertEqual(th["waitingOn"], "user")

        th = self.vrj("resolve", "T-001", "--wt", self.wt, "--kind", "answered", "--body", "ok")
        self.assertEqual(th["status"], "resolved")
        self.assertEqual(th["resolution"]["kind"], "answered")
        self.assertEqual(th["resolution"]["by"], "user")

        th = self.vrj("reopen", "1", "--wt", self.wt)
        self.assertEqual(th["status"], "open")
        self.assertNotIn("resolution", th)
        self.assertEqual(th["comments"][-1]["events"], ["reopen"])

        # The file reads cleanly and parses.
        with open(th["file"]) as f:
            text = f.read()
        self.assertIn("## c1 · user", text)
        self.assertEqual(store.Store(self.wt).check(), [])

    def test_text_output_and_flags_after_verb(self):
        out, _ = self.vr("comment", "--wt", self.wt, "--path", "b.txt", "--lines", "1",
                         "--body", "rename")
        self.assertRegex(out, r"^created T-001 c1 \(.*T-001-b\.md\)")
        out, _ = self.vr("list", "--wt", self.wt)
        self.assertIn("T-001  open", out)
        self.assertIn("b.txt:1", out)
        self.assertIn("waiting on claude", out)

    def test_claudecode_default_author_and_session(self):
        with mock.patch.dict(os.environ, {"CLAUDECODE": "1", "CLAUDE_CODE_SESSION_ID": "sess-1"}):
            th = self.vrj("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1",
                          "--body", "x")
            self.assertEqual(th["comments"][0]["author"], "claude")
            self.assertEqual(th["claude_session"], "sess-1")
            th = self.vrj("--wt", self.wt, "--as", "user", "reply", "T-001", "--body", "y")
            self.assertEqual(th["comments"][1]["author"], "user")
        th = self.vrj("--wt", self.wt, "reply", "T-001", "--body", "z")
        self.assertEqual(th["comments"][2]["author"], "user")

    def test_old_side_and_absolute_path(self):
        commit(self.wt, {"b.txt": "bee\nsee\n"})
        os.environ["VR_BASE"] = "HEAD~1"
        th = self.vrj("--wt", self.wt, "comment", "--path", os.path.join(self.wt, "b.txt"),
                      "--lines", "1", "--side", "old", "--body", "old side")
        self.assertEqual(th["path"], "b.txt")
        self.assertEqual(th["side"], "old")

    def test_errors(self):
        out, err = self.vr("--wt", self.wt, "reply", "T-007", "--body", "x", rc=1)
        self.assertIn("no thread T-007", err)
        out, _ = self.vr("--json", "--wt", self.wt, "reply", "T-007", "--body", "x", rc=1)
        self.assertIn("error", json.loads(out))
        _, err = self.vr("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "5",
                         "--body", "x", rc=1)
        self.assertIn("past the end", err)
        _, err = self.vr("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1", rc=1)
        self.assertIn("--body", err)
        _, err = self.vr("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1",
                         "--body", "-", stdin="  \n", rc=1)
        self.assertIn("empty", err)
        _, err = self.vr("--wt", self.wt, "show", "bogus", rc=1)
        self.assertIn("bad thread id", err)
        _, err = self.vr("--wt", os.path.join(self.tmp, "nope"), "list", rc=1)
        self.assertIn("not a directory", err)


class ReadVerbsTest(CliBase):
    def _mk(self, path="src/a.go", lines="10-11", body="change this", **kw):
        return self.vrj("--wt", self.wt, "comment", "--path", path, "--lines", lines,
                        "--body", body, **kw)

    def test_list_filters(self):
        self._mk(body="a?")                                   # T-001 open, waiting claude
        self._mk(body="b")                                    # T-002 resolved
        self.vr("--wt", self.wt, "resolve", "T-002")
        self._mk(body="c")                                    # T-003 claude replied
        self.vr("--wt", self.wt, "--as", "claude", "reply", "T-003", "--body", "done")
        store.Store(self.wt).apply({"op": "event", "thread": "T-001", "event": "sent"}, "user")

        ids = lambda d: [t["id"] for t in d["threads"]]
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list")), ["T-001", "T-002", "T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list", "--open")), ["T-001", "T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list", "--sent")), ["T-001"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list", "--mine")), ["T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "--as", "claude", "list", "--mine")), ["T-001"])

    def test_list_all_worktrees(self):
        # Regression: /v:review only saw the cwd's worktree, not the one the UI reviews.
        from vr.tests.test_gitx import git
        other = os.path.join(self.tmp, "wt2")
        git(self.wt, "worktree", "add", "-q", "-b", "feat/two", other)
        st2 = store.Store(other)
        st2.apply({"op": "create", "path": "b.txt", "lines": [1, 1], "body": "fix it"}, "user")
        st2.apply({"op": "event", "thread": "T-001", "event": "sent"}, "user")
        d = self.vrj("--wt", self.wt, "list", "--sent", "--all-worktrees")
        self.assertEqual(d["threads"], [])
        self.assertEqual([(w["key"], [t["id"] for t in w["threads"]]) for w in d["worktrees"]],
                         [("feat__two", ["T-001"])])
        self.assertEqual(os.path.realpath(d["worktrees"][0]["wt"]), os.path.realpath(other))

    def test_binary_file_thread_has_no_code(self):
        png = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\n"
        commit(self.wt, {"logo.png": png})
        th = self._mk(path="logo.png", lines="1")
        self.assertEqual((th["lines"], th["binary"], th["snippet"]), ([1, 1], True, []))
        out, _ = self.vr("--wt", self.wt, "show", "T-001", "--now")
        self.assertNotIn("\0", out)
        self.assertIn("logo.png: binary file, no code excerpt.", out)
        # a thread written before vr knew binaries: raw bytes in its file
        with open(th["file"]) as f:
            text = f.read()
        with open(th["file"], "w") as f:
            f.write(text.replace("---\n\n## c1", "---\n\n```\n" + png + "```\n\n## c1"))
        from vr import runner
        prompt = runner.build_prompt(self.wt, store.Store(self.wt).get("T-001"), "answer")
        self.assertNotIn("\0", prompt)
        self.assertIn("binary file, no code excerpt", prompt)
        out, _ = self.vr("--wt", self.wt, "show", "T-001")
        self.assertNotIn("\0", out)

    def test_show_plain_is_the_file(self):
        th = self._mk()
        out, _ = self.vr("--wt", self.wt, "show", "T-001")
        with open(th["file"]) as f:
            self.assertEqual(out, f.read().rstrip("\n") + "\n")

    def test_show_now_moved(self):
        self._mk()
        write(self.wt, "src/a.go", "new 1\nnew 2\n" + SRC)    # uncommitted insert above
        out, _ = self.vr("--wt", self.wt, "show", "T-001", "--now")
        self.assertIn("## now (worktree) · anchor: moved", out)
        self.assertIn("src/a.go:12-13 (was 10-11)", out)
        self.assertIn("> 12  line 10", out)
        self.assertIn("\n   2  new 2", out)       # 12-10 = 2: first context line
        self.assertIn("  23  line 21", out)        # 13+10: last context line
        self.assertNotIn("line 22", out.split("## now")[1])
        d = self.vrj("--wt", self.wt, "show", "T-001", "--now")
        self.assertEqual(d["now"]["state"], "moved")
        self.assertEqual(d["now"]["lines"], [12, 13])
        self.assertEqual(d["now"]["code"]["start"], 2)
        self.assertEqual(d["now"]["code"]["end"], 23)

    def test_show_now_changed_and_outdated(self):
        self._mk()
        commit(self.wt, {"src/a.go": SRC.replace("line 10\n", "LINE TEN\n")})
        d = self.vrj("--wt", self.wt, "show", "T-001", "--now")
        self.assertEqual(d["now"]["state"], "changed")
        self.assertEqual(d["now"]["lines"], [10, 11])
        self.assertRegex(d["now"]["suggested_commit"], r"^[0-9a-f]{7,}$")
        commit(self.wt, {"src/a.go": "gone\n"})
        out, _ = self.vr("--wt", self.wt, "show", "T-001", "--now")
        self.assertIn("anchor: outdated", out)
        self.assertIn("no longer in this file (the file still exists)", out)
        self.assertIn("1  gone", out)  # nearest current code
        self.assertIn("pin: outdated (its lines were removed or rewritten after the comment; the file", out)
        git(self.wt, "rm", "-q", "src/a.go")
        git(self.wt, "commit", "-qm", "drop a.go")
        d = self.vrj("--wt", self.wt, "show", "T-001", "--now")
        self.assertFalse(d["now"]["file_exists"])
        self.assertIsNone(d["now"]["code"])
        out, _ = self.vr("--wt", self.wt, "show", "T-001", "--now")
        self.assertIn("src/a.go: file deleted (not in the worktree)", out)
        self.assertIn("pin: outdated (its file was deleted after the comment)", out)

    def test_discard_needs_an_unpinned_thread(self):
        # The server's rule (pin.NEEDS): a thread on its code is resolved,
        # not cleared, by `discard` or `resolve --kind discarded` alike.
        th = self._mk()
        for argv in (("discard", "T-001"), ("resolve", "T-001", "--kind", "discarded")):
            _, err = self.vr("--wt", self.wt, "--as", "user", *argv, rc=1)
            self.assertIn("T-001 is pinned to its code", err)
        self.assertEqual(store.Store(self.wt).get(th["id"])["status"], "open")
        os.unlink(os.path.join(self.wt, "src/a.go"))  # its file is gone: outdated
        th = self.vrj("--wt", self.wt, "--as", "user", "discard", "T-001")
        self.assertEqual(th["resolution"]["kind"], "discarded")

    def test_check_and_restore(self):
        th = self._mk()
        out, _ = self.vr("--wt", self.wt, "check")
        self.assertIn("ok: 1 thread", out)
        with open(th["file"], "a") as f:
            f.write("## c9 broken header\n")
        out, _ = self.vr("--wt", self.wt, "check", rc=1)
        self.assertIn("malformed comment header", out)
        out, _ = self.vr("--wt", self.wt, "list")
        self.assertIn("T-001  BROKEN", out)
        os.unlink(th["file"])
        d = self.vrj("--wt", self.wt, "restore", "main")
        self.assertEqual(d["restored"], ["T-001"])
        self.assertTrue(os.path.exists(th["file"]))
        self.vr("--wt", self.wt, "check")
        _, err = self.vr("--wt", self.wt, "restore", "nope", rc=1)
        self.assertIn("no archive", err)


class ShimTest(CliBase):
    def run_shim(self, *argv, cwd, stdin=None):
        env = dict(os.environ)
        env.pop("PYTHONPATH", None)
        return subprocess.run([SHIM, *argv], cwd=cwd, env=env, input=stdin,
                              capture_output=True, text=True, timeout=60)

    def test_shim_is_executable(self):
        self.assertTrue(os.access(SHIM, os.X_OK))

    def test_default_wt_is_cwd_worktree_and_path_relative_to_cwd(self):
        sub = os.path.join(self.wt, "src")
        p = self.run_shim("--json", "comment", "--path", "a.go", "--lines", "3",
                          "--body", "-", cwd=sub, stdin="from stdin\n")
        self.assertEqual(p.returncode, 0, p.stderr)
        th = json.loads(p.stdout)
        self.assertEqual(th["path"], "src/a.go")
        self.assertEqual(th["comments"][0]["body"], "from stdin")
        self.assertTrue(th["file"].startswith(os.path.realpath(self.wt)) or
                        th["file"].startswith(self.wt))
        p = self.run_shim("list", cwd=sub)
        self.assertIn("T-001", p.stdout)

    def test_symlinked_shim(self):
        link = os.path.join(self.tmp, "vr")
        os.symlink(SHIM, link)
        p = subprocess.run([link, "--help"], capture_output=True, text=True, timeout=30,
                           env={k: v for k, v in os.environ.items() if k != "PYTHONPATH"})
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("usage: vr", p.stdout)


class ServerProcessTest(CliBase):
    def setUp(self):
        super().setUp()
        self.port = free_port()
        self.addCleanup(lambda: cli.stop_server())

    def fake_argv(self, host, port):
        # Stand-in server: cmdline contains "serve" like the real one.
        return [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"]

    def test_open_status_stop(self):
        _, _ = self.vr("status", rc=1)
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("--wt", self.wt, "open", "--port", str(self.port))
            self.assertTrue(d["started"])
            self.assertEqual(d["url"], f"http://verse.test:{self.port}/?wt={self.wt}")
            pid = d["pid"]
            # Second open reuses it.
            d2 = self.vrj("open", self.wt, "--port", str(self.port + 1))
            self.assertFalse(d2["started"])
            self.assertEqual(d2["pid"], pid)
            self.assertEqual(d2["port"], self.port)
        out, _ = self.vr("status")
        self.assertIn(f"pid {pid}", out)
        d = self.vrj("stop")
        self.assertEqual(d["pid"], pid)
        self.assertFalse(cli._pid_alive(pid))
        self.assertFalse(os.path.exists(cli.pidfile_path()))
        self.vr("status", rc=1)

    def test_open_binds_server_to_worktree_repo(self):
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("--wt", self.wt, "open", "--port", str(self.port))
        self.assertEqual(cli.read_pidfile()["repo"], os.path.realpath(self.wt))
        other = make_repo({"x.go": "package x\n"})
        _, err = self.vr("open", other, "--port", str(self.port), rc=1)
        self.assertIn("serves " + os.path.realpath(self.wt), err)
        self.assertIn("vr stop", err)
        self.assertEqual(cli.read_pidfile()["pid"], d["pid"])

    def test_stale_pidfile_replaced(self):
        p = subprocess.Popen([sys.executable, "-c", "pass"])
        p.wait()
        cli.write_pidfile(p.pid, self.port, "0.0.0.0")
        self.assertIsNone(cli.running())
        self.assertFalse(os.path.exists(cli.pidfile_path()))
        # A live pid that isn't a server (no "serve" in its cmdline) is stale too.
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        self.addCleanup(other.wait)
        self.addCleanup(other.kill)
        cli.write_pidfile(other.pid, self.port, "0.0.0.0")
        self.assertIsNone(cli.running())
        os.makedirs(cli.state_dir(), exist_ok=True)
        with open(cli.pidfile_path(), "w") as f:
            f.write("garbage")
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("--wt", self.wt, "open", "--port", str(self.port))
        self.assertTrue(d["started"])
        self.assertEqual(cli.read_pidfile()["pid"], d["pid"])

    def test_open_with_relative_state_and_archive_dirs(self):
        # The daemon runs from ~: relative dirs must reach it resolved.
        def argv(host, port):
            code = ("import os, runpy, sys; print('ENV', os.environ['VR_STATE_DIR'], "
                    "os.environ['VR_ARCHIVE_DIR'], flush=True); "
                    f"sys.argv = ['http.server', '{port}', '--bind', '127.0.0.1']; "
                    "runpy.run_module('http.server', run_name='__main__')")
            return [sys.executable, "-c", code]
        old = os.getcwd()
        os.chdir(self.tmp)
        self.addCleanup(os.chdir, old)
        os.environ.update(VR_STATE_DIR="rel-state", VR_ARCHIVE_DIR="rel-archive")
        with mock.patch.object(cli, "_serve_argv", argv):
            self.vrj("--wt", self.wt, "open", "--port", str(self.port))
        state = os.path.join(os.path.realpath(self.tmp), "rel-state")
        self.assertEqual(os.path.realpath(cli.state_dir()), state)
        self.vrj("stop")
        with open(os.path.join(state, "serve.log")) as f:
            log = f.read()
        self.assertRegex(log, r"ENV /\S+/rel-state /\S+/rel-archive")

    def test_open_reports_failed_start(self):
        argv = lambda h, p: [sys.executable, "-c", "import sys; print('boom serve'); sys.exit(3)"]
        with mock.patch.object(cli, "_serve_argv", argv):
            _, err = self.vr("--wt", self.wt, "open", "--port", str(self.port), rc=1)
        self.assertIn("exited with code 3", err)
        self.assertIn("boom serve", err)
        self.assertIsNone(cli.read_pidfile())

    def test_serve_calls_server_lazily_and_manages_pidfile(self):
        seen = {}

        def serve(host="0.0.0.0", port=4800):
            seen.update(host=host, port=port, pid=cli.read_pidfile()["pid"])

        fake = types.ModuleType("vr.server")
        fake.serve = serve
        import vr
        with mock.patch.dict(sys.modules, {"vr.server": fake}), \
                mock.patch.object(vr, "server", fake, create=True), \
                mock.patch("signal.signal"):
            self.vr("serve", "--host", "127.0.0.1", "--port", str(self.port))
        self.assertEqual(seen, {"host": "127.0.0.1", "port": self.port, "pid": os.getpid()})
        self.assertIsNone(cli.read_pidfile())


class AskTest(CliBase):
    def setUp(self):
        super().setUp()
        self.vr("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1", "--body", "q?")

    def test_ask_server_down(self):
        port = free_port()
        _, err = self.vr("--wt", self.wt, "ask", "T-001", "--port", str(port), rc=1)
        self.assertIn("not running", err)
        self.assertIn("vr open", err)

    def test_ask_posts_job(self):
        got = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                n = int(self.headers["Content-Length"])
                got.append((self.path, self.headers.get("X-VR"), json.loads(self.rfile.read(n))))
                code = 202 if self.headers.get("X-VR") == "1" else 403
                body = json.dumps({"id": "R-0001", "state": "queued"} if code == 202 else {"error": "csrf"}).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(("127.0.0.1", free_port()), H)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        self.addCleanup(srv.server_close)
        self.addCleanup(srv.shutdown)
        port = srv.server_address[1]
        out, _ = self.vr("--wt", self.wt, "ask", "T-001", "--mode", "fix", "--force",
                         "--port", str(port))
        self.assertIn("queued fix job for T-001 (R-0001)", out)
        path, xvr, body = got[0]
        self.assertEqual((path, xvr), ("/api/threads/T-001/ask", "1"))
        self.assertEqual(body, {"wt": self.wt, "mode": "fix", "force": True})
        _, err = self.vr("--wt", self.wt, "ask", "T-009", "--port", str(port), rc=1)
        self.assertIn("no thread T-009", err)


if __name__ == "__main__":
    unittest.main()
