import contextlib
import io
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import types
import unittest
from unittest import mock

from deck import cli, gitx, store
from deck.tests.test_gitx import commit, git, make_repo, write, _TEMPS

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SHIM = os.path.join(ROOT, "bin", "deck")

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
        self.tmp = tempfile.mkdtemp(prefix="deck-cli-")
        _TEMPS.append(self.tmp)
        self.env = mock.patch.dict(os.environ, {
            "DECK_ARCHIVE_DIR": os.path.join(self.tmp, "archive"),
            "DECK_STATE_DIR": os.path.join(self.tmp, "state"),
            "DECK_AS": "user",
        })
        self.env.start()
        for k in ("CLAUDECODE", "DECK_PORT", "DECK_BASE"):
            os.environ.pop(k, None)
        self.addCleanup(self.env.stop)
        self.wt = make_repo({"src/a.go": SRC, "b.txt": "bee\n"})
        store_ = store.Store(self.wt)
        self.threads_dir = store_.threads_dir

    def deck(self, *argv, stdin=None, rc=0):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                mock.patch("sys.stdin", io.StringIO(stdin or "")):
            code = cli.main(list(argv))
        self.assertEqual(code, rc, f"deck {argv}: rc={code}\nstdout={out.getvalue()}\nstderr={err.getvalue()}")
        return out.getvalue(), err.getvalue()

    def vrj(self, *argv, **kw):
        out, _ = self.deck("--json", *argv, **kw)
        return json.loads(out)


class ArtifactCommandTest(CliBase):
    def test_archive_and_carry(self):
        other = os.path.join(self.tmp, "topic")
        self.deck("artifact", "md", "overview", "--wt", self.wt, stdin="# Overview")
        gitx.run(self.wt, ["worktree", "add", "-q", "-b", "topic", other])
        out, _ = self.deck("order", "--wt", other)
        self.assertIn("deck carry", out)
        self.assertEqual(self.vrj("carry", self.wt, "--wt", other)["copied"], ["overview.md"])
        self.deck("archive", "overview.md", "--wt", other)
        self.assertEqual([i["name"] for i in self.vrj("archive", "--wt", other)["items"]], ["overview.md"])
        self.deck("archive", "overview.md", "--wt", other, rc=1)
        self.deck("archive", "--restore", "overview.md", "--wt", other)
        with open(os.path.join(other, "project/materials/overview.md"), "w") as f:
            f.write("# Changed")
        out, _ = self.deck("carry", other, "--wt", self.wt)
        self.assertIn("differs, combine by hand: overview.md", out)

    def test_order_moves_blocks_without_changing_artifacts(self):
        from deck.artifacts import artifacts, move_artifact
        def order(*args):
            return self.vrj("order", "--wt", self.wt, *args)["items"]

        self.assertEqual(order(), [])
        self.assertFalse(os.path.exists(os.path.join(self.wt, "project/materials")))
        for name in ("a.md", "b b.md", "c.md", "d.md"):
            self.deck("artifact", "md", name, "--wt", self.wt, stdin="# " + name)
        revisions = {item["name"]: item["revision"] for item in order()}
        result = order("a.md", "c.md", "d.md")
        self.assertEqual([item.get("step") for item in result], [1, 2, 3, None])
        result = order("--before", "c.md", "b b.md")
        self.assertEqual([item["name"] for item in result], ["a.md", "b b.md", "c.md", "d.md"])
        move_artifact(self.wt, "c.md", revisions["c.md"], False)
        result = order("--after", "d.md", "a.md")
        self.assertEqual([item["step"] for item in result], [1, 2, 3])
        for args in [("c.md",), ("../file.md",), ("a.md", "a.md"), ("--before", "a.md", "a.md"),
                     ("--after", "missing.md", "d.md"), ("--remove",)]:
            self.deck("order", "--wt", self.wt, *args, rc=1)
        move_artifact(self.wt, "c.md", revisions["c.md"], True)
        self.assertEqual([item["name"] for item in order()], ["b b.md", "c.md", "d.md", "a.md"])
        result = order("--remove", "c.md")
        self.assertNotIn("step", result[-1])
        self.assertEqual({item["name"]: item["revision"] for item in artifacts(self.wt)}, revisions)
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")

    def test_order_refuses_unsafe_metadata(self):
        self.deck("artifact", "md", "a.md", "--wt", self.wt, stdin="# Keep")
        path = os.path.join(self.wt, "project/materials/.order")
        os.symlink("a.md", path)
        self.deck("order", "a.md", "--wt", self.wt, rc=1)
        self.assertTrue(os.path.islink(path))
        with open(path) as f:
            self.assertEqual(f.read(), "# Keep")

    def test_all_templates_round_trip(self):
        from deck.artifacts import artifacts
        kinds = self.vrj("artifact")
        self.assertEqual(set(row["kind"] for row in kinds),
                         {"diagram", "map", "source", "trace", "md", "proof", "rationale", "question"})
        sha = git(self.wt, "rev-parse", "HEAD").strip()
        for row in kinds:
            kind = row["kind"]
            with self.subTest(kind=kind):
                sample, _ = self.deck("artifact", kind)
                for name in ("before.png", "after.png", "demo.webm") if kind == "md" else ():
                    write(self.wt, "project/materials/media/" + name, "x")
                result = self.vrj("artifact", kind, "example-" + kind, "--commit", "HEAD",
                                  "--wt", self.wt, stdin=sample)
                doc = artifacts(self.wt, result["name"])
                self.assertEqual(doc["commit"], sha)
                if kind == "md":
                    self.assertNotIn("category", doc)
                else:
                    self.assertEqual(doc["category"], kind)
                    self.assertEqual(doc["label"], row["label"])
                self.assertNotIn("deck-kind:", doc["text"])
                if row["input"] == "JSON":
                    self.assertEqual(doc["kind"], "html")
                    self.assertIn(json.loads(sample)["title"], doc["text"])
                else:
                    self.assertEqual(doc["text"], sample)
                    self.assertEqual(len(doc.get("media", {})), 3 if kind == "md" else 0)
                self.assertNotIn("url", result)
        self.assertEqual(len(artifacts(self.wt)), len(kinds))
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")

    def test_freeform_markdown_and_optional_diagram_depth(self):
        from deck.artifacts import artifacts
        text = "One observation. No required heading or sections.\n"
        self.deck("artifact", "md", "finding", "--wt", self.wt, stdin=text)
        # Writing about the syntax asks for no file.
        self.deck("artifact", "md", "about", "--wt", self.wt, stdin="Use `src=\"media/a.png\"` or `<deck-map>`.\n\n```html\n<img src=\"media/b.png\">\n```\n")
        self.assertEqual(artifacts(self.wt, "finding.md")["text"], text)
        root = {"title": "Architecture", "columns": [[{"id": "api"}], [{"id": "db"}]],
                "links": [{"from": "api", "to": "db", "label": "writes"}]}
        self.deck("artifact", "diagram", "simple", "--wt", self.wt, stdin=json.dumps(root))
        root["columns"][0][0]["inside"] = {"title": "API", "columns": [[{"id": "api"}]],
                                         "links": root["links"]}
        # db is visible in the parent, but missing at this level.
        self.deck("artifact", "diagram", "bad", "--wt", self.wt, stdin=json.dumps(root), rc=1)
        root["columns"][0][0]["inside"]["columns"].append([{"id": "db"}])
        self.deck("artifact", "diagram", "nested", "--wt", self.wt, stdin=json.dumps(root))
        root["columns"][1][0]["id"] = "api"
        self.deck("artifact", "diagram", "duplicate", "--wt", self.wt, stdin=json.dumps(root), rc=1)

    def test_map_with_source_and_no_external_connections(self):
        from deck.artifacts import artifacts
        part = {"id": "a", "file": "a.py", "start": 12, "code": "print('</script>')"}
        data = {"title": "Local", "module": "app", "parts": [part]}
        self.deck("artifact", "map", "local", "--wt", self.wt, stdin=json.dumps(data))
        page = artifacts(self.wt, "local.html")["text"]
        self.assertIn(r"print('\u003c/script>')", page)
        part["start"] = -1
        self.deck("artifact", "map", "bad", "--wt", self.wt, stdin=json.dumps(data), rc=1)
        part["start"] = 12
        data["edges"] = [{"from": "a", "to": "missing"}]
        self.deck("artifact", "map", "bad", "--wt", self.wt, stdin=json.dumps(data), rc=1)

    def test_proof_with_media(self):
        from deck.artifacts import artifacts
        shots = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, shots)
        for name, data in (("a.png", b"\x89PNG a"), ("b.webm", b"\x1aE b"), ("c.svg", b"<svg/>")):
            with open(os.path.join(shots, name), "wb") as f:
                f.write(data)
        a, b, c = (os.path.join(shots, n) for n in ("a.png", "b.webm", "c.svg"))
        page = "# Works\n\n![Fixed](media/a.png)\n\n![Moving](media/b.webm)\n"
        self.deck("artifact", "proof", "p", "--wt", self.wt, "--media", c, stdin=page, rc=1)
        self.deck("artifact", "proof", "p", "--wt", self.wt, "--media", a, b, stdin=page)
        self.assertEqual(artifacts(self.wt, "p.md")["label"], "Proof")
        with open(a, "wb") as f:
            f.write(b"another")
        self.deck("artifact", "proof", "q", "--wt", self.wt, "--media", a, stdin=page, rc=1)
        with open(os.path.join(self.wt, "project/materials/media/a.png"), "rb") as f:
            self.assertEqual(f.read(), b"\x89PNG a")
        self.deck("artifact", "proof", "numbers", "--wt", self.wt, stdin="# Faster\n\n| Before | After |\n| --- | --- |\n| 86 ms | 39 ms |\n")
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")

    def test_comments_show_media_and_parts(self):
        shot = os.path.join(tempfile.mkdtemp(), "a.png")
        self.addCleanup(shutil.rmtree, os.path.dirname(shot))
        with open(shot, "wb") as f:
            f.write(b"\x89PNG a")
        where = ("comment", "--path", "src/a.go", "--lines", "1", "--wt", self.wt, "--body", "-")
        broken = '<deck-trace><script type="application/json">{"cases": []}</script></deck-trace>'
        self.deck(*where, stdin=broken, rc=1)
        self.deck(*where, stdin="![Fixed](media/a.png)", rc=1)
        self.assertFalse(os.path.exists(os.path.join(self.wt, "project", "materials", "media")))
        made = self.vrj(*where, "--media", shot, stdin="![Fixed](media/a.png)")
        tid = made.get("id") or made["thread"]
        self.deck("reply", tid, "--wt", self.wt, "--body", "-", stdin=broken, rc=1)
        self.deck("reply", tid, "--wt", self.wt, "--body", "About `<deck-trace>` and ![it](media/a.png)")
        self.deck("resolve", tid, "--wt", self.wt, "--media", shot, rc=1)
        self.deck("resolve", tid, "--wt", self.wt)

    def test_do_not_replace_files_or_follow_links(self):
        from deck.artifacts import artifacts
        self.deck("artifact", "question", "doc.md", "--wt", self.wt, stdin="# First")
        self.deck("artifact", "rationale", "doc", "--wt", self.wt, stdin="# New", rc=1)
        self.assertEqual(artifacts(self.wt, "doc.md")["text"], "# First")
        link = os.path.join(self.wt, "project", "materials", "link.md")
        os.symlink("../../src/a.go", link)
        self.deck("artifact", "question", "link", "--wt", self.wt, stdin="# Other", rc=1)
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")

    def test_reject_invalid_input_before_initializing(self):
        for kind, name, data in [
            ("md", "empty", "  "),
            ("diagram", "empty", '{"title":"Test","columns":[[]]}'),
            ("diagram", "nested", '{"title":"Test","columns":[[{"id":"a","inside":[]}]]}'),
            ("diagram", "invalid", '{"title":"Test","columns":[[{"id":"a"}],[{"id":"b"}]],'
             '"links":[{"from":"a","to":"b"}]}'),
            ("map", "graph", '{"title":"Test","module":"orders","callers":[],"uses":[],'
                             '"parts":[{"id":"a"}],"edges":[{"from":"a","to":"b"}]}'),
            ("source", "code", '{"file":"a.py","code":"x","title":"x","steps":[{"from":1,"to":2}]}'),
            ("trace", "empty", '{"title":"A","cases":[]}'),
            ("trace", "bad", "[]"),
            ("trace", "invalid", "{"),
            ("question", "bad.html", "# Heading"),
            ("question", "../outside", "# Heading"),
            ("question", ".hidden", "# Heading"),
            ("rationale", "empty", " "),
            ("md", "gone", '# T\n\n<deck-compare before="media/no.png"></deck-compare>'),
            ("md", "broken", '# T\n\n<deck-trace><script type="application/json">{"cases": []}</script></deck-trace>'),
            ("md", "early", '# T\n\n<deck-map>\n<script type="application/json">{"module": "</script>"}</script>\n</deck-map>'),
            ("md", "bare", '# T\n\n<deck-diagram>{"columns": []}</deck-diagram>'),
            ("proof", "talk", "# It works\n\nTrust me."),
            ("proof", "gone", "# It works\n\n![Fixed](media/nope.png)"),
        ]:
            with self.subTest(kind=kind, name=name):
                self.deck("artifact", kind, name, "--wt", self.wt, stdin=data, rc=1)
        self.assertFalse(os.path.exists(os.path.join(self.wt, "project", "materials")))

    def test_snapshot_and_script_boundaries(self):
        from deck.artifacts import artifacts
        content = self.vrj("artifact", "trace")
        content["title"] = "A & B"
        content["cases"][0]["steps"][0]["code"] = "</script><script>unexpected()</script>"
        with mock.patch.object(cli, "running", return_value={"port": 4999, "repo": cli.repo_of(self.wt)}):
            result = self.vrj("artifact", "trace", "route #1", "--wt", self.wt, stdin=json.dumps(content))
        self.assertTrue(result["url"].endswith("#artifact=route%20%231.html"))
        item = artifacts(self.wt, result["name"])
        self.assertIsNone(item["commit"])
        self.assertEqual(item["title"], "A & B")
        self.assertNotIn("<script>unexpected()", item["text"])
        self.assertIn(r"\u003c/script>", item["text"])


class WriteVerbsTest(CliBase):
    def test_commit_range_and_rewrite(self):
        git(self.wt, "switch", "-c", "work")
        first = commit(self.wt, {"a": "A"}, "first")
        last = commit(self.wt, {"b": "B"}, "last")
        th = self.vrj("--wt", self.wt, "comment", "--from", first[:9], "--commit", "HEAD",
                      "--body", "Should we split these?")
        self.assertEqual((th["start"], th["commit"], th["subject"]), (first, last, "last"))
        self.assertNotIn("path", th)
        self.assertIn("pin: pinned", self.deck("--wt", self.wt, "show", th["id"], "--now")[0])
        git(self.wt, "commit", "--amend", "-qm", "replace")
        report = self.vrj("--wt", self.wt, "sync")
        self.assertEqual(report["outdated"][0]["commit"], last)
        self.assertIn("Commit left the branch", self.deck("--wt", self.wt, "sync")[0])
        self.assertIn(last[:7], self.deck("--wt", self.wt, "list")[0])

    def test_path_discussions(self):
        for path, kind in (("src/a.go", "file"), ("src", "folder")):
            th = self.vrj("--wt", self.wt, "comment", "--path", path, "--scope", kind,
                          "--body", "Why here?")
            self.assertEqual(th["scope"], kind)
            self.assertNotIn("lines", th)
            write(self.wt, "src/a.go", "")
            msg, _ = self.deck("--wt", self.wt, "show", th["id"], "--now")
            self.assertIn("pin: pinned", msg)
            self.assertIn(kind + " " + path, msg)
        self.assertEqual(self.vrj("--wt", self.wt, "sync")["counts"]["ok"], 2)

    def test_comment_reply_resolve_reopen_cycle(self):
        th = self.vrj("--wt", self.wt, "comment", "--path", "src/a.go", "--lines", "5-6",
                      "--body", "Why is this here?")
        self.assertEqual(th["id"], "T-001")
        self.assertEqual(th["lines"], [5, 6])
        self.assertEqual(th["snippet"], ["line 5", "line 6"])
        self.assertEqual(th["comments"][0]["author"], "user")
        self.assertEqual(th["intent"], "question")
        self.assertEqual(th["waitingOn"], "agent")

        th = self.vrj("--wt", self.wt, "--as", "agent", "reply", "T-1", "--body", "-",
                      stdin="Because of X.\n## c9 · fake · 2026-01-01T00:00:00Z\n")
        self.assertEqual(th["comments"][1]["author"], "agent")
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
        out, _ = self.deck("comment", "--wt", self.wt, "--path", "b.txt", "--lines", "1",
                         "--body", "rename")
        self.assertRegex(out, r"^created T-001 c1 \(.*T-001-b\.md\)")
        out, _ = self.deck("list", "--wt", self.wt)
        self.assertIn("T-001  open", out)
        self.assertIn("b.txt:1", out)
        self.assertIn("waiting on agent", out)

    def test_who_writes_by_default(self):
        def who(tty=False, **env):
            stdin = mock.Mock(isatty=lambda: tty)
            with mock.patch.dict(os.environ, env), mock.patch("sys.stdin", stdin):
                if "DECK_AS" not in env:
                    os.environ.pop("DECK_AS", None)
                return cli.default_author()
        self.assertEqual(who(), "agent")  # any agent's shell tool
        self.assertEqual(who(tty=True), "user")
        self.assertEqual(who(tty=True, CLAUDECODE="1"), "agent")
        self.assertEqual(who(DECK_AS="user"), "user")
        th = self.vrj("--wt", self.wt, "--as", "claude", "comment", "--path", "b.txt", "--lines", "1", "--body", "x")
        self.assertEqual(th["comments"][0]["author"], "agent")  # the old name still works

    def test_old_side_and_absolute_path(self):
        commit(self.wt, {"b.txt": "bee\nsee\n"})
        os.environ["DECK_BASE"] = "HEAD~1"
        th = self.vrj("--wt", self.wt, "comment", "--path", os.path.join(self.wt, "b.txt"),
                      "--lines", "1", "--side", "old", "--body", "old side")
        self.assertEqual(th["path"], "b.txt")
        self.assertEqual(th["side"], "old")

    def test_errors(self):
        out, err = self.deck("--wt", self.wt, "reply", "T-007", "--body", "x", rc=1)
        self.assertIn("no thread T-007", err)
        out, _ = self.deck("--json", "--wt", self.wt, "reply", "T-007", "--body", "x", rc=1)
        self.assertIn("error", json.loads(out))
        _, err = self.deck("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "5",
                         "--body", "x", rc=1)
        self.assertIn("past the end", err)
        _, err = self.deck("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1", rc=1)
        self.assertIn("--body", err)
        _, err = self.deck("--wt", self.wt, "comment", "--path", "b.txt", "--lines", "1",
                         "--body", "-", stdin="  \n", rc=1)
        self.assertIn("empty", err)
        _, err = self.deck("--wt", self.wt, "show", "bogus", rc=1)
        self.assertIn("bad thread id", err)
        _, err = self.deck("--wt", os.path.join(self.tmp, "nope"), "list", rc=1)
        self.assertIn("not a directory", err)


class ReadVerbsTest(CliBase):
    def _mk(self, path="src/a.go", lines="10-11", body="change this", **kw):
        return self.vrj("--wt", self.wt, "comment", "--path", path, "--lines", lines,
                        "--body", body, **kw)

    def test_list_filters(self):
        self._mk(body="a?")                                   # T-001 open, waiting on an agent
        self._mk(body="b")                                    # T-002 resolved
        self.deck("--wt", self.wt, "resolve", "T-002")
        self._mk(body="c")                                    # T-003 an agent replied
        self.deck("--wt", self.wt, "--as", "agent", "reply", "T-003", "--body", "done")

        ids = lambda d: [t["id"] for t in d["threads"]]
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list")), ["T-001", "T-002", "T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list", "--open")), ["T-001", "T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "list", "--mine")), ["T-003"])
        self.assertEqual(ids(self.vrj("--wt", self.wt, "--as", "agent", "list", "--mine")), ["T-001"])

    def test_list_all_worktrees(self):
        # Regression: /v:review only saw the cwd's worktree, not the one the UI reviews.
        from deck.tests.test_gitx import git
        other = os.path.join(self.tmp, "wt2")
        git(self.wt, "worktree", "add", "-q", "-b", "feat/two", other)
        st2 = store.Store(other)
        st2.apply({"op": "create", "path": "b.txt", "lines": [1, 1], "body": "fix it"}, "user")
        d = self.vrj("--wt", self.wt, "list", "--open", "--all-worktrees")
        self.assertEqual(d["threads"], [])
        self.assertEqual([(w["key"], [t["id"] for t in w["threads"]]) for w in d["worktrees"]],
                         [("feat__two", ["T-001"])])
        self.assertEqual(os.path.realpath(d["worktrees"][0]["wt"]), os.path.realpath(other))

    def test_binary_file_thread_has_no_code(self):
        png = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\n"
        commit(self.wt, {"logo.png": png})
        th = self._mk(path="logo.png", lines="1")
        self.assertEqual((th["lines"], th["binary"], th["snippet"]), ([1, 1], True, []))
        out, _ = self.deck("--wt", self.wt, "show", "T-001", "--now")
        self.assertNotIn("\0", out)
        self.assertIn("logo.png: binary file, no code excerpt.", out)
        # a thread written before deck knew binaries: raw bytes in its file
        with open(th["file"]) as f:
            text = f.read()
        with open(th["file"], "w") as f:
            f.write(text.replace("---\n\n## c1", "---\n\n```\n" + png + "```\n\n## c1"))
        out, _ = self.deck("--wt", self.wt, "show", "T-001")
        self.assertNotIn("\0", out)

    def test_show_plain_is_the_file(self):
        th = self._mk()
        out, _ = self.deck("--wt", self.wt, "show", "T-001")
        with open(th["file"]) as f:
            self.assertEqual(out, f.read().rstrip("\n") + "\n")

    def test_show_now_moved(self):
        self._mk()
        write(self.wt, "src/a.go", "new 1\nnew 2\n" + SRC)    # uncommitted insert above
        out, _ = self.deck("--wt", self.wt, "show", "T-001", "--now")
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
        out, _ = self.deck("--wt", self.wt, "show", "T-001", "--now")
        self.assertIn("anchor: outdated", out)
        self.assertIn("no longer in this file (the file still exists)", out)
        self.assertIn("1  gone", out)  # nearest current code
        self.assertIn("pin: outdated (its lines were removed or rewritten after the comment; the file", out)
        git(self.wt, "rm", "-q", "src/a.go")
        git(self.wt, "commit", "-qm", "drop a.go")
        d = self.vrj("--wt", self.wt, "show", "T-001", "--now")
        self.assertFalse(d["now"]["file_exists"])
        self.assertIsNone(d["now"]["code"])
        out, _ = self.deck("--wt", self.wt, "show", "T-001", "--now")
        self.assertIn("src/a.go: file deleted (not in the worktree)", out)
        self.assertIn("pin: outdated (its file was deleted after the comment)", out)

    def test_discard_needs_an_unpinned_thread(self):
        # The server's rule (pin.NEEDS): a thread on its code is resolved,
        # not cleared, by `discard` or `resolve --kind discarded` alike.
        th = self._mk()
        for argv in (("discard", "T-001"), ("resolve", "T-001", "--kind", "discarded")):
            _, err = self.deck("--wt", self.wt, "--as", "user", *argv, rc=1)
            self.assertIn("T-001 is pinned to its code", err)
        self.assertEqual(store.Store(self.wt).get(th["id"])["status"], "open")
        os.unlink(os.path.join(self.wt, "src/a.go"))  # its file is gone: outdated
        th = self.vrj("--wt", self.wt, "--as", "user", "discard", "T-001")
        self.assertEqual(th["resolution"]["kind"], "discarded")

    def test_check_and_restore(self):
        th = self._mk()
        out, _ = self.deck("--wt", self.wt, "check")
        self.assertIn("ok: 1 thread", out)
        with open(th["file"], "a") as f:
            f.write("## c9 broken header\n")
        out, _ = self.deck("--wt", self.wt, "check", rc=1)
        self.assertIn("malformed comment header", out)
        out, _ = self.deck("--wt", self.wt, "list")
        self.assertIn("T-001  BROKEN", out)
        os.unlink(th["file"])
        d = self.vrj("--wt", self.wt, "restore", "main")
        self.assertEqual(d["restored"], ["T-001"])
        self.assertTrue(os.path.exists(th["file"]))
        self.deck("--wt", self.wt, "check")
        _, err = self.deck("--wt", self.wt, "restore", "nope", rc=1)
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
        link = os.path.join(self.tmp, "deck")
        os.symlink(SHIM, link)
        p = subprocess.run([link, "--help"], capture_output=True, text=True, timeout=30,
                           env={k: v for k, v in os.environ.items() if k != "PYTHONPATH"})
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn("usage: deck", p.stdout)


class FreePortTest(unittest.TestCase):
    def test_skips_a_port_another_program_has(self):
        with socket.create_server(("127.0.0.1", free_port())) as other:
            taken = other.getsockname()[1]
            self.assertGreater(cli.free_port(taken), taken)
            with self.assertRaisesRegex(cli.CliError, "taken by another program"):
                cli.free_port(taken, exact=True)


class ServerProcessTest(CliBase):
    def setUp(self):
        super().setUp()
        self.port = free_port()
        self.addCleanup(lambda: cli.stop_server())

    def fake_argv(self, host, port):
        # Stand-in server: cmdline contains "serve" like the real one.
        return [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"]

    def test_artifact_link(self):
        self.deck("context", "--init", "--wt", self.wt)
        self.deck("open", self.wt, "--artifact", "missing.md", rc=1)
        self.assertFalse(os.path.exists(cli.pidfile_path()))
        write(self.wt, "project/materials/map #1.html", "<title>Map</title>")
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("open", self.wt, "--port", str(self.port), "--artifact", "map #1.html")
            self.assertEqual(d["url"], f"http://localhost:{self.port}/?wt={self.wt}#artifact=map%20%231.html")

    def test_links_to_each_level(self):
        write(self.wt, "src/a b.js", "function run() {}\n")
        sha = gitx.commit_sha(self.wt, "HEAD")
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            def link(*args):
                return self.vrj("open", self.wt, "--port", str(self.port), *args)["url"].split("?wt=" + self.wt)[1]
            self.assertEqual(link(), "")
            self.assertTrue(os.path.isfile(os.path.join(self.wt, "project/context.json")))
            self.assertEqual(link("--commit", "HEAD"), f"&mode=commits&to={sha}&view=structure")
            self.assertEqual(link("--code", "src/a b.js#run"), "&mode=worktree&file=src/a%20b.js&at=run")
            self.assertEqual(link("--code", "old.js#gone", "--commit", "HEAD"), f"&mode=commits&to={sha}&file=old.js&at=gone")
        for bad in (["--code", "src/a b.js#gone"], ["--code", "../x"], ["--commit", "HEAD", "--structure"], ["--commit", "nope"]):
            self.deck("open", self.wt, *bad, rc=1)

    def test_open_guide(self):
        self.deck("open", self.wt, "--guide", rc=1)
        self.deck("artifact", "md", "step #1.md", "--wt", self.wt, stdin="# Start")
        self.deck("order", "step #1.md", "--wt", self.wt)
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            data = self.vrj("open", self.wt, "--guide", "--port", str(self.port))
            self.assertTrue(data["url"].endswith("#artifact=step%20%231.md&guide=1"))

    def test_open_status_stop(self):
        _, _ = self.deck("status", rc=1)
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("--wt", self.wt, "open", "--port", str(self.port))
            self.assertTrue(d["started"])
            self.assertEqual(d["url"], f"http://localhost:{self.port}/?wt={self.wt}")
            self.assertEqual((d["baseRef"], d["baseFound"]), (gitx.base_ref(self.wt), True))
            pid = d["pid"]
            # Second open reuses it.
            git(self.wt, "branch", "side")
            d2 = self.vrj("open", self.wt, "--port", str(self.port + 1), "--base", "side")
            self.assertFalse(d2["started"])
            self.assertEqual(d2["url"], f"http://localhost:{self.port}/?wt={self.wt}&base=side")
            self.assertEqual((d2["baseRef"], d2["baseFound"]), ("side", True))
            self.assertEqual(d2["pid"], pid)
            self.assertEqual(d2["port"], self.port)
            tree = self.vrj("open", self.wt, "--structure")
            self.assertTrue(tree["url"].endswith("&view=structure"))
        out, _ = self.deck("status")
        self.assertIn(f"pid {pid}", out)
        d = self.vrj("stop")
        self.assertEqual(d["pid"], pid)
        self.assertFalse(cli._pid_alive(pid))
        self.assertFalse(os.path.exists(cli.pidfile_path()))
        self.deck("status", rc=1)

    def test_open_binds_server_to_worktree_repo(self):
        with mock.patch.object(cli, "_serve_argv", self.fake_argv):
            d = self.vrj("--wt", self.wt, "open", "--port", str(self.port))
        self.assertEqual(cli.read_pidfile()["repo"], os.path.realpath(self.wt))
        other = make_repo({"x.go": "package x\n"})
        _, err = self.deck("open", other, "--port", str(self.port), rc=1)
        self.assertIn("serves " + os.path.realpath(self.wt), err)
        self.assertIn("deck stop", err)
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
            code = ("import os, runpy, sys; print('ENV', os.environ['DECK_STATE_DIR'], "
                    "os.environ['DECK_ARCHIVE_DIR'], flush=True); "
                    f"sys.argv = ['http.server', '{port}', '--bind', '127.0.0.1']; "
                    "runpy.run_module('http.server', run_name='__main__')")
            return [sys.executable, "-c", code]
        old = os.getcwd()
        os.chdir(self.tmp)
        self.addCleanup(os.chdir, old)
        os.environ.update(DECK_STATE_DIR="rel-state", DECK_ARCHIVE_DIR="rel-archive")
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
            _, err = self.deck("--wt", self.wt, "open", "--port", str(self.port), rc=1)
        self.assertIn("exited with code 3", err)
        self.assertIn("boom serve", err)
        self.assertIsNone(cli.read_pidfile())

    def test_serve_calls_server_lazily_and_manages_pidfile(self):
        seen = {}

        def serve(host="0.0.0.0", port=4800, repo=None):
            seen.update(host=host, port=port, repo=repo, pid=cli.read_pidfile()["pid"])

        fake = types.ModuleType("deck.server")
        fake.serve = serve
        import deck
        with mock.patch.dict(sys.modules, {"deck.server": fake}), \
                mock.patch.object(deck, "server", fake, create=True), \
                mock.patch("signal.signal"):
            self.deck("serve", "--wt", self.wt, "--host", "127.0.0.1", "--port", str(self.port))
        self.assertEqual(seen, {"host": "127.0.0.1", "port": self.port,
                                "repo": os.path.realpath(self.wt), "pid": os.getpid()})
        self.assertIsNone(cli.read_pidfile())


class SyncTest(CliBase):
    """`deck sync`: the bulk re-place pass /v:review runs."""

    def setUp(self):
        super().setUp()
        # T-001 on the init commit's lines 20-21; a later commit edits them
        # (outdated). T-002 on that commit's lines 5-6; an amend shifts them
        # with the code unchanged (an orphan sync repins).
        self.deck("--wt", self.wt, "comment", "--path", "src/a.go", "--lines", "20-21", "--body", "Loop here?")
        commit(self.wt, {"src/a.go": SRC.replace("line 20\n", "line twenty\n")}, "edit 20")
        self.deck("--wt", self.wt, "comment", "--path", "src/a.go", "--lines", "5-6", "--body", "Rename x")
        write(self.wt, "src/a.go", "top\ntop2\n" + SRC.replace("line 20\n", "line twenty\n"))
        git(self.wt, "commit", "-q", "-a", "--amend", "-m", "edit 20 (amended)")
        self.head = git(self.wt, "rev-parse", "--short=7", "HEAD").strip()

    def test_text(self):
        out, _ = self.deck("--wt", self.wt, "sync", "--dry-run")
        self.assertIn("would repin T-002 src/a.go:5-6 → src/a.go:7-8", out)
        out, _ = self.deck("--wt", self.wt, "sync")
        lines = out.splitlines()
        self.assertEqual(lines[0], f"sync main @{self.head}: 2 open · 1 repinned · 1 outdated")
        self.assertEqual(lines[1], "repinned T-002 src/a.go:5-6 → src/a.go:7-8")
        self.assertEqual(lines[2], "outdated T-001 src/a.go:22-23 (was 20-21) its lines changed after the comment "
                                   f"(commit {self.head}) [question] Loop here?")
        out, _ = self.deck("--wt", self.wt, "sync")
        self.assertEqual(out.splitlines()[0], f"sync main @{self.head}: 2 open · 1 ok · 1 outdated")
        self.deck("--wt", self.wt, "resolve", "T-1")
        self.deck("--wt", self.wt, "resolve", "T-2")
        out, _ = self.deck("--wt", self.wt, "sync")
        self.assertEqual(out, f"sync main @{self.head}: no open threads\n")

    def test_json(self):
        out, _ = self.deck("--wt", self.wt, "--json", "sync")
        self.assertEqual(out.count("\n"), 1)  # one compact line
        d = json.loads(out)
        self.assertEqual(set(d), {"wt", "key", "head", "dry", "counts", "repinned", "outdated",
                                  "orphan", "lost", "failed", "broken"})
        self.assertEqual(d["counts"], {"open": 2, "ok": 0, "repinned": 1, "outdated": 1, "orphan": 0,
                                       "lost": 0, "failed": 0, "broken": 0})
        self.assertEqual((d["head"], d["repinned"][0]["to"]), (self.head, "src/a.go:7-8"))
        self.assertEqual(d["outdated"][0]["suggestedCommit"], self.head)
        th = self.vrj("--wt", self.wt, "show", "T-2")
        self.assertEqual((th["lines"], th["comments"][-1]["events"]), ([7, 8], ["repin"]))

    def test_held(self):
        from deck import pin
        held = "a merge is in progress, so pin states are provisional until it is finished or aborted"
        with mock.patch.object(pin, "why_held", return_value=held):
            out, err = self.deck("--wt", self.wt, "--json", "sync", rc=1)
            self.assertEqual(json.loads(out), {"error": f"Nothing synced: {held}", "held": True})
            out, err = self.deck("--wt", self.wt, "sync", rc=1)
            self.assertEqual((out, err), ("", f"deck: Nothing synced: {held}\n"))
        self.assertEqual(len(self.vrj("--wt", self.wt, "show", "T-2")["comments"]), 1)


class AskGoneTest(CliBase):
    def test_ask_is_not_a_verb(self):
        # The background jobs are gone: argparse rejects the verb.
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as cm:
            cli.main(["--wt", self.wt, "ask", "T-001"])
        self.assertEqual(cm.exception.code, 2)
        self.assertIn("invalid choice", err.getvalue())


class DefaultsTest(CliBase):
    """No worktree or repo is assumed: they come from cwd, --wt or DECK_REPO."""

    def test_worktree_from_cwd_or_clear_error(self):
        cwd = os.getcwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(os.path.join(self.wt, "src"))
        self.assertEqual(cli.resolve_wt(), os.path.realpath(self.wt))
        os.chdir(self.tmp)
        with self.assertRaises(cli.CliError) as e:
            cli.resolve_wt()
        self.assertIn("not inside a git worktree; cd into one or pass --wt", str(e.exception))
        self.assertEqual(cli.resolve_wt(self.wt), os.path.realpath(self.wt))

    def test_serve_repo(self):
        cwd = os.getcwd()
        self.addCleanup(os.chdir, cwd)
        os.chdir(self.tmp)
        self.assertEqual(cli.serve_repo(self.wt), os.path.realpath(self.wt))
        with mock.patch.dict(os.environ, {"DECK_REPO": self.wt}):
            self.assertEqual(cli.serve_repo(), os.path.realpath(self.wt))
        with self.assertRaises(cli.CliError):
            cli.serve_repo()

    def test_page_url_is_localhost(self):
        self.assertEqual(cli.page_url(4800, "/w t"), "http://localhost:4800/?wt=/w%20t")
        self.assertEqual(cli.page_url(4800, "/w", "origin/main"),
                         "http://localhost:4800/?wt=/w&base=origin/main")

    def test_base_option(self):
        self.deck("--wt", self.wt, "--base", "side", "list")
        self.assertIsNone(getattr(gitx._base_here, "ref", None))  # gone after the command
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit) as e:
            cli.main(["--wt", self.wt, "--base=-rf", "list"])
        self.assertEqual(e.exception.code, 2)
        self.assertIn("--base: bad base", err.getvalue())


if __name__ == "__main__":
    unittest.main()
