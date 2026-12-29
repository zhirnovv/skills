import http.client
import io
import json
import os
import shutil
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import zipfile
from urllib.parse import quote

from deck import anchor, gitx, pin, server, store, viewed
from deck.tests.test_gitx import commit, git, make_repo, write


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.archive = tempfile.mkdtemp(prefix="deck-arch-")
        os.environ["DECK_ARCHIVE_DIR"] = cls.archive
        os.environ["DECK_BASE"] = "main"
        cls.repo = make_repo({"a.go": "".join(f"line {i}\n" for i in range(1, 21)),
                              "dir/b.txt": "bee\n", "pnpm-lock.yaml": "lock: 1\n",
                              ".gitignore": "/project\n"})
        git(cls.repo, "checkout", "-q", "-b", "feat")
        commit(cls.repo, {"a.go": "".join(f"line {i}\n" for i in range(1, 21)).replace(
            "line 5\n", "line five\n"), "pnpm-lock.yaml": "lock: 2\n"}, "edit five")
        with open(os.path.join(cls.repo, "a.go")) as f:
            write(cls.repo, "a.go", "top\n" + f.read())
        write(cls.repo, "new.txt", "untracked\n")
        cls.ui = tempfile.mkdtemp(prefix="deck-ui-")
        write(cls.ui, "index.html", "<!doctype html><title>deck</title>")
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
        os.environ.pop("DECK_BASE", None)

    def req(self, method, path, body=None, headers=None, xvr=True):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = dict(headers or {})
        if xvr and method != "GET":
            h["X-Deck"] = "1"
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

    def test_media_in_ranges(self):
        write(self.repo, "project/materials/media/clip.webm", "0123456789")
        url = self.q("/api/artifacts/media", name="clip.webm")
        code, body, r = self.req("GET", url)
        self.assertEqual((code, body, r.getheader("Content-Type"), r.getheader("Accept-Ranges")),
                         (200, b"0123456789", "video/webm", "bytes"))
        for ask, code, want, said in (("bytes=0-1", 206, b"01", "bytes 0-1/10"), ("bytes=7-", 206, b"789", "bytes 7-9/10"),
                                      ("bytes=-3", 206, b"789", "bytes 7-9/10"), ("bytes=5-99", 206, b"56789", "bytes 5-9/10"),
                                      ("bytes=10-", 416, b"", "bytes */10"), ("bytes=5-2", 416, b"", "bytes */10")):
            with self.subTest(ask=ask):
                got = self.req("GET", url, headers={"Range": ask})
                self.assertEqual((got[0], got[1], got[2].getheader("Content-Range")), (code, want, said))
        self.assertEqual(self.req("GET", self.q("/api/artifacts/media", name="../../a.go"))[0], 404)
        self.assertEqual(self.req("GET", self.q("/api/artifacts/media"))[0], 404)

    def test_context_read_only_and_scoped(self):
        def read(**kw):
            return self.req("GET", self.q("/api/context", **kw))[:2]
        self.assertEqual(read(), (200, {"wt": self.repo, "overview": None, "text": "", "problem": None, "updated": None}))
        old, new = "project/CONTEXT.md", "project/context.json"
        write(self.repo, old, "Local decision")
        self.addCleanup(os.unlink, os.path.join(self.repo, old))
        self.assertEqual(read()[1]["text"], "Local decision")
        write(self.repo, new, '{"title": "T", "summary": "S"}')
        self.addCleanup(os.unlink, os.path.join(self.repo, new))
        self.assertEqual(read()[1], {"wt": self.repo, "overview": {"title": "T", "summary": "S"}, "text": "", "problem": None,
                                     "updated": os.stat(os.path.join(self.repo, new)).st_mtime})
        write(self.repo, new, '{"title": 3}')
        self.assertIn("title must be text", read()[1]["problem"])
        self.assertNotEqual(read(wt=self.ui)[0], 200)

    def test_standalone_html_exports(self):
        route = "/api/artifacts/export"
        files = {"intro.md": "# Hello </script><script>bad()</script>\n[Open](intro.html)",
                 "intro.html": "<button onclick='this.textContent=1'>Go</button>",
                 "INTRO-2.md": "# Another page"}
        for name, data in files.items():
            path = "project/materials/" + name
            write(self.repo, path, data)
            self.addCleanup(os.unlink, os.path.join(self.repo, path))

        def payload(page):
            return json.loads(page.split(b'id="artifact">', 1)[1].split(b"</script>", 1)[0])[:2]

        status, raw, reply = self.req("GET", self.q(route, name="intro.md", format="html"))
        self.assertEqual(status, 200)
        self.assertIn("intro.html", reply.getheader("Content-Disposition"))
        self.assertNotIn(b"<script>bad()", raw)
        self.assertIn(b"function renderMarkdown(", raw)
        self.assertIn(b"#reader-body article", raw)
        doc, mapping = payload(raw)
        self.assertEqual(doc["text"], files["intro.md"])
        self.assertEqual(mapping, {"intro.md": "intro.html"})
        from deck.artifacts import reorder
        reorder(self.repo, ["intro.md", "intro.html"])
        status, raw, _ = self.req("GET", self.q(route, format="html"))
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            names = archive.namelist()
            self.assertEqual(len(set(n.casefold() for n in names)), 3)
            self.assertTrue(all(n.endswith(".html") for n in names))
            interactive = archive.read("intro.html")
            self.assertIn(b"frame.sandbox = 'allow-scripts'", interactive)
            self.assertNotIn(b"<button onclick=", interactive)
            doc, mapping = payload(interactive)
            self.assertEqual(set(mapping.values()), set(names))
            self.assertEqual(doc["guide"], {"step": 2, "total": 2, "prev": "intro.md", "next": None})
            self.assertEqual(payload(archive.read(mapping["intro.md"]))[0]["guide"]["next"], "intro.html")
            self.assertNotIn("guide", payload(archive.read(mapping["INTRO-2.md"]))[0])
            for source, target in mapping.items():
                self.assertEqual(payload(archive.read(target))[0]["text"], files[source])
        self.assertEqual(self.req("GET", self.q(route, format="html", name="../x.md"))[0], 400)
        self.assertEqual(self.req("GET", self.q(route, format="bad"))[0], 400)

    def test_knowledge_marks_what_the_branch_shares(self):
        def notes(**kw):
            code, body, _ = self.req("GET", self.q("/api/knowledge", **kw))
            self.assertEqual(code, 200)
            return {i["path"]: i["change"] for i in body["items"]}

        self.addCleanup(shutil.rmtree, os.path.join(self.repo, "knowledge"), ignore_errors=True)
        self.assertEqual(notes(), {})
        write(self.repo, "knowledge/deep/fact.md", "one\ntwo\nthree\n")
        write(self.repo, "knowledge/data.csv", "1")
        self.assertEqual(notes(), {"knowledge/deep/fact.md": "new"})
        git(self.repo, "add", "knowledge")
        git(self.repo, "commit", "-qm", "note")
        self.addCleanup(git, self.repo, "reset", "-q", "HEAD~1")
        self.assertEqual(notes(base="HEAD"), {"knowledge/deep/fact.md": None})
        write(self.repo, "knowledge/deep/fact.md", "one\ntwo\n3\n")
        self.assertEqual(notes(base="HEAD"), {"knowledge/deep/fact.md": "edited"})
        self.assertEqual(self.req("GET", self.q("/api/knowledge", base="nope"))[0], 400)

    def test_question_lifecycle(self):
        route = "/api/artifacts"
        name = "decision.md"
        path = "project/materials/" + name
        write(self.repo, path, "<!-- deck-commit: abcdef0 -->\n<!-- deck-kind: question -->\n# Which way?\n")
        self.addCleanup(os.unlink, os.path.join(self.repo, path))

        def doc():
            return self.req("GET", self.q(route, name=name))[1]

        def change(action, **data):
            body = dict(name=name, revision=doc()["revision"])
            body.update(data)
            return self.req("POST", self.q(route + "/" + action), body)[0]

        self.assertEqual(doc()["status"], "open")
        self.assertEqual(change("answer", answer=" "), 400)
        self.assertEqual(change("answer", answer="A", revision="stale"), 409)
        self.assertEqual(change("answer", answer=None), 409)
        self.assertEqual(change("answer", answer="Use **A**."), 200)
        self.assertEqual(doc()["status"], "answered")
        self.assertEqual(doc()["commit"], "abcdef0")
        self.assertIn("## Answer\n\nUse **A**.", doc()["text"])
        self.assertNotIn("deck-answer", doc()["text"])
        self.assertEqual(change("answer", answer="B"), 409)
        self.assertEqual(change("archive"), 200)
        archived = self.req("GET", self.q(route + "/archive"))[1]["items"][0]
        self.assertEqual(archived["status"], "answered")
        self.assertEqual(self.req("POST", self.q(route + "/restore"), archived)[0], 200)
        self.assertEqual(change("answer", answer=None), 200)
        self.assertEqual(doc()["status"], "open")
        self.assertIn("## Previous answer\n\nUse **A**.", doc()["text"])
        self.assertEqual(change("answer", answer="B"), 200)
        self.assertIn("## Answer\n\nB", doc()["text"])
        write(self.repo, path, "# Normal note")
        self.assertEqual(change("answer", answer="No"), 400)
        self.assertEqual(doc()["text"], "# Normal note")

    def test_archive_and_restore(self):
        url = "/api/artifacts"
        archive = url + "/archive"
        name = "diagram #1.html"
        content = "<title>Map</title><button>Test</button>"
        for file, text in [(name, content), ("start.md", "[Map](diagram%20%231.html)")]:
            path = "project/materials/" + file
            write(self.repo, path, text)
            self.addCleanup(os.unlink, os.path.join(self.repo, path))
        doc = self.req("GET", self.q(url, name=name))[1]
        body = {"name": name, "revision": doc["revision"]}
        self.assertEqual(self.req("POST", self.q(archive), body, xvr=False)[0], 403)
        self.assertEqual(self.req("POST", self.q(archive, wt=self.ui), body)[0], 400)
        self.assertEqual(self.req("POST", self.q(archive), body)[0], 200)
        self.assertEqual(self.req("GET", self.q(url, name=name))[0], 404)
        active = self.req("GET", self.q(url))[1]["items"]
        self.assertEqual([item["name"] for item in active], ["start.md"])
        self.assertNotIn("links", active[0])
        saved = self.req("GET", self.q(archive))[1]["items"]
        self.assertEqual([item["name"] for item in saved], [name])
        self.assertNotIn("text", saved[0])
        for fmt in ("html", "source"):
            self.assertEqual(self.req("GET", self.q(url + "/export", name=name, format=fmt))[0], 404)
            raw = self.req("GET", self.q(url + "/export", format=fmt))[1]
            with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
                self.assertEqual(bundle.namelist(), ["start.html" if fmt == "html" else "start.md"])
        self.assertEqual(self.req("POST", self.q(url + "/restore"), body)[0], 200)
        self.assertEqual(self.req("GET", self.q(archive))[1]["items"], [])
        self.assertEqual(self.req("GET", self.q(url, name=name))[1], doc)
        self.assertEqual(self.req("GET", self.q(url + "/export", name=name))[1], content.encode())

    def test_artifact_exports(self):
        route = "/api/artifacts/export"
        self.assertEqual(self.req("GET", self.q(route))[0], 404)
        name = '日本 #1 "x".html'
        files = {name: "\ufeff<!-- deck-commit: c0e2566 -->\r\n<script>1</script>",
                 "intro.md": "# Start", ".order": "intro.md\n", ".hidden.md": "secret",
                 "nested/file.md": "secret", "notes.txt": "secret"}
        for filename, data in files.items():
            path = "project/materials/" + filename
            write(self.repo, path, data)
            self.addCleanup(os.unlink, os.path.join(self.repo, path))
        link = os.path.join(self.repo, "project/materials/link.md")
        os.symlink("intro.md", link)
        self.addCleanup(os.unlink, link)
        status, raw, reply = self.req("GET", self.q(route, name=name))
        self.assertEqual((status, raw), (200, files[name].encode()))
        self.assertEqual(reply.getheader("Content-Type"), "application/octet-stream")
        self.assertEqual(reply.getheader("X-Content-Type-Options"), "nosniff")
        disposition = reply.getheader("Content-Disposition")
        self.assertTrue(disposition.startswith("attachment;"))
        self.assertIn("filename*=UTF-8''" + quote(name), disposition)
        status, raw, reply = self.req("GET", self.q(route))
        self.assertEqual(status, 200)
        self.assertEqual(reply.getheader("Content-Type"), "application/zip")
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            self.assertEqual(archive.namelist(), ["intro.md", name])
            for entry in archive.namelist():
                self.assertEqual(archive.read(entry), files[entry].encode())
        for bad in ("", "../test.md", ".hidden.md", "notes.txt", "a\n.md"):
            self.assertEqual(self.req("GET", self.q(route, name=bad))[0], 400)
        for missing in ("missing.md", "link.md"):
            self.assertEqual(self.req("GET", self.q(route, name=missing))[0], 404)
        self.assertEqual(self.req("GET", self.q(route, wt=self.ui))[0], 400)

    def test_artifacts_read_only_and_scoped(self):
        url = "/api/artifacts"
        path = "project/materials/test #1.html"
        body = "<title>Report</title><script>window.example = 1</script>"
        write(self.repo, path, body)
        self.addCleanup(os.unlink, os.path.join(self.repo, path))
        response, data, _ = self.req("GET", self.q(url))
        self.assertEqual(response, 200)
        self.assertEqual(data["items"][0]["title"], "Report")
        self.assertNotIn("text", data["items"][0])
        response, data, reply = self.req("GET", self.q(url, name="test #1.html"))
        self.assertEqual(response, 200)
        self.assertEqual(data["text"], body)
        self.assertIn("application/json", reply.getheader("Content-Type"))
        self.assertEqual(self.req("GET", self.q(url, name="missing.md"))[0], 404)
        self.assertEqual(self.req("GET", self.q(url, name="../CONTEXT.md"))[0], 400)
        self.assertEqual(self.req("GET", self.q(url, wt=self.ui))[0], 400)
        self.assertEqual(self.req("POST", self.q(url))[0], 405)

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
        smuggled = (f"POST {self.q('/api/threads')} HTTP/1.1\r\nHost: x\r\nX-Deck: 1\r\n"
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
        for k, v in (("X-Deck", "1"), ("Content-Type", "application/json"),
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
        self.assertNotIn("since", d)
        # "since" (the removed "since" compare) is an unknown mode now.
        st, d, _ = self.req("GET", self.q("/api/diff", mode="since"))
        self.assertEqual(st, 400)
        st, d, _ = self.req("GET", self.q("/api/diff", mode="bogus"))
        self.assertEqual(st, 400)

    def test_structure_snapshot(self):
        for mode in ("head", "worktree"):
            _, d, _ = self.req("GET", self.q("/api/diff", mode=mode))
            st, tree, _ = self.req("GET", self.q("/api/structure", rev=d["target"]))
            self.assertEqual(st, 200)
            self.assertIn("dir/b.txt", tree["paths"])
            self.assertEqual("new.txt" in tree["paths"], mode == "worktree")
            self.assertFalse(any(p.startswith("project/") for p in tree["paths"]))
        self.assertEqual(self.req("GET", self.q("/api/structure", rev="--help"))[0], 400)

    def test_structure_light_diff(self):
        for mode in ("head", "worktree", "commits"):
            _, full, _ = self.req("GET", self.q("/api/diff", mode=mode))
            _, light, _ = self.req("GET", self.q("/api/diff", mode=mode, structure=1))
            self.assertNotIn("patch", light)
            self.assertEqual(light["files"], [{k: f[k] for k in ("path", "oldPath", "status")}
                                               for f in full["files"]])
            self.assertEqual(full["target"], light["target"])

    def test_commit_discussion(self):
        url = self.q("/api/threads")
        body = {"scope": "commit", "commit": gitx.head(self.repo), "body": "Should we split this?"}
        st, th, _ = self.req("POST", url, body)
        self.assertEqual(st, 201, th)
        self.assertEqual(th["subject"], "edit five")
        self.assertEqual(th["pin"]["pin"], "pinned")
        self.assertIsNone(th["anchor"]["lines"])
        self.assertTrue(th["cantRepin"])
        for invalid in (dict(body, lines=[1]), dict(body, path="a.go"), dict(body, commit="main"),
                        dict(body, start="--help"), dict(body, commit="worktree")):
            self.assertEqual(self.req("POST", url, invalid)[0], 400, invalid)

    def test_structure_threads(self):
        url = self.q("/api/threads")
        for scope, path in (("file", "a.go"), ("folder", "dir")):
            body = {"scope": scope, "path": path, "body": "Does this belong here?"}
            st, th, _ = self.req("POST", url, body)
            self.assertEqual(st, 201, th)
            self.assertEqual(th["scope"], scope)
            self.assertIsNone(th["anchor"]["lines"])
            self.assertEqual(th["pin"]["pin"], "pinned")
            self.assertTrue(th["cantRepin"])
            for invalid in (dict(body, path="../outside"), dict(body, lines=[1]),
                            dict(body, scope="unknown"), dict(body, path="missing"),
                            dict(body, scope="file" if scope == "folder" else "folder")):
                self.assertEqual(self.req("POST", url, invalid)[0], 400, invalid)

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

        # Threads are answered and resolved in the terminal, not here.
        for op in ("reply", "resolve", "reopen", "discard"):
            self.assertEqual(self.req("POST", self.q(f"/api/threads/{tid}/{op}"), {"body": "x"})[0], 404, op)
        self.assertEqual(self.req("POST", self.q("/api/threads/T-999/repin"), {})[0], 404)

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

    def test_ask_and_jobs_routes_are_gone(self):
        st, th, _ = self.req("POST", self.q("/api/threads"),
                             {"path": "dir/b.txt", "lines": [1, 1], "body": "q?"})
        st, d, _ = self.req("POST", self.q(f"/api/threads/{th['id']}/ask"), {"mode": "answer"})
        self.assertEqual(st, 404)
        st, d, _ = self.req("GET", "/api/jobs")
        self.assertEqual(st, 404)
        st, d, _ = self.req("POST", "/api/jobs/J1/stop", {})
        self.assertEqual(st, 404)
        self.assertFalse(hasattr(self.srv.app, "runner"))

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
            # the opening event names the viewed history's rev, nothing else
            self.assertEqual(set(hello), {"type", "wt", "viewedRev"})
            # a write made outside the server (CLI path) is seen by the stat watch
            store.Store(self.repo).apply(
                {"op": "create", "path": "dir/b.txt", "lines": [1, 1], "body": "hi"}, "agent")
            read_until(lambda e: e == {"type": "changed", "what": "threads", "wt": self.repo})
            # A hub event for another worktree stays with it; one for this
            # worktree, or for none, reaches the stream.
            self.srv.app.hub.publish({"type": "changed", "what": "threads", "wt": "/elsewhere", "tag": "E8"})
            self.srv.app.hub.publish({"type": "changed", "what": "refs", "tag": "A9"})
            self.srv.app.hub.publish({"type": "changed", "what": "threads", "wt": self.repo, "tag": "W9"})
            read_until(lambda e: e.get("tag") == "W9")
            self.assertIn(b"A9", buf)
            self.assertNotIn(b"E8", buf)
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

    def _thread(self, tid):
        _, d, _ = self.req("GET", self.q("/api/threads"))
        return next(t for t in d["threads"] if t["id"] == tid)

    def test_refusals_are_409(self):
        from unittest import mock
        _, th, _ = self.req("POST", self.q("/api/threads"),
                            {"path": "dir/b.txt", "lines": [1, 1], "body": "Rename this."})
        tid = th["id"]
        held = "a merge is in progress, so pin states are provisional until it is finished or aborted"
        with mock.patch.object(pin, "why_held", return_value=held):
            self.assertEqual(self._thread(tid)["cantRepin"], f"{tid} not repinned: {held}")
            st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": [1, 1]})
            self.assertEqual((st, d["error"]), (409, f"{tid} not repinned: {held}"))
            st, d, _ = self.req("POST", "/api/threads/repin-auto", {"wt": self.repo})
            self.assertEqual((st, d["error"]), (409, f"Nothing repinned: {held}"))
        st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": [99, 99]})
        self.assertEqual(st, 409)  # nowhere to put it (past the end of the file)
        self.assertIn("past the end", d["error"])
        st, d, _ = self.req("POST", f"/api/threads/{tid}/repin", {"wt": self.repo, "lines": "x"})
        self.assertEqual(st, 400)
    # --- static ---
    def test_static(self):
        st, body, r = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertTrue(r.getheader("Content-Type").startswith("text/html"))
        self.assertIn(b"<title>deck</title>", body)
        st, body, r = self.req("GET", "/app.js")
        self.assertTrue(r.getheader("Content-Type").startswith("text/javascript"))
        st, _, _ = self.req("GET", "/../../etc/passwd")
        self.assertEqual(st, 404)
        st, _, _ = self.req("GET", "/%2e%2e/%2e%2e/etc/passwd")
        self.assertEqual(st, 404)
        st, _, _ = self.req("POST", "/", {}, xvr=True)
        self.assertEqual(st, 405)

    def test_base_is_a_parameter_of_each_request(self):
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head"))
        self.assertEqual((st, d["baseRef"], d["baseFound"]), (200, "main", True))
        self.assertIn("a.go", [f["path"] for f in d["files"]])
        # Against feat itself: HEAD is the merge-base, nothing to show.
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head", baseRef="feat"))
        self.assertEqual((st, d["baseRef"], d["files"]), (200, "feat", []))
        st, lg, _ = self.req("GET", self.q("/api/log", baseRef="feat"))
        self.assertEqual((lg["baseRef"], lg["commits"]), ("feat", []))
        st, g, _ = self.req("GET", self.q("/api/graph", baseRef="feat"))
        self.assertEqual(g["baseRef"], "feat")
        # It never leaks into the next request.
        st, d, _ = self.req("GET", self.q("/api/log"))
        self.assertEqual((d["baseRef"], len(d["commits"])), ("main", 1))
        # Unknown: the root commit, said so.
        st, d, _ = self.req("GET", self.q("/api/log", baseRef="nope"))
        self.assertEqual((st, d["baseRef"], d["baseFound"]), (200, "nope", False))
        # Option-like or with spaces: refused.
        for bad in ("-x", "a b"):
            st, d, _ = self.req("GET", self.q("/api/log", baseRef=bad))
            self.assertEqual(st, 400, bad)
            self.assertIn("bad base", d["error"])

    def test_refs(self):
        st, d, _ = self.req("GET", self.q("/api/refs", baseRef="feat"))
        self.assertEqual(st, 200)
        self.assertEqual((d["default"], d["baseRef"]), ("main", "feat"))
        self.assertEqual(sorted(d["refs"]), ["feat", "main"])


class DiffEdgeTest(unittest.TestCase):
    """build_diff / diff_range / pick_wt on a type change, a large file,
    commit ranges and a deleted worktree (no HTTP needed)."""

    def setUp(self):
        self._base = os.environ.get("DECK_BASE")
        os.environ["DECK_BASE"] = "main"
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
            os.environ.pop("DECK_BASE", None)
        else:
            os.environ["DECK_BASE"] = self._base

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
        os.environ["DECK_BASE"] = "does-not-exist"
        self.assertFalse(gitx.base_found(self.repo))
        # the merge-base falls back to the root commit
        self.assertEqual(gitx.merge_base(self.repo), gitx.rev_parse(self.repo, "main"))


class RepoStateTest(unittest.TestCase):
    """A merge or rebase stopped at a conflict: repo_state names it, the
    worktree view marks the conflicted file, and pin actions wait."""

    def setUp(self):
        self._base = os.environ.get("DECK_BASE")
        os.environ["DECK_BASE"] = "main"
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
            os.environ.pop("DECK_BASE", None)
        else:
            os.environ["DECK_BASE"] = self._base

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
        self.assertIn(held, server.why_not_repin(self.repo, self.st.get(self.th["id"])))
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


class RepinTest(unittest.TestCase):
    """Threads whose commit was rewritten."""

    def setUp(self):
        self._env = {k: os.environ.get(k) for k in ("DECK_BASE", "DECK_ARCHIVE_DIR")}
        os.environ["DECK_BASE"] = "main"
        os.environ["DECK_ARCHIVE_DIR"] = tempfile.mkdtemp(prefix="deck-arch-")
        self.repo = make_repo({"keep.go": "k1\nk2\n", ".gitignore": "/project\n"})
        git(self.repo, "checkout", "-q", "-b", "feat")
        commit(self.repo, {"a.go": "one\ntwo\nthree\n", "b.go": "uno\ndos\n"}, "feat")
        st = store.Store(self.repo)
        new = lambda path, n: st.apply({"op": "create", "anchor": anchor.capture(self.repo, path, [n, n]),
                                        "body": "Look."}, "user")["id"]
        self.lost, self.lost2 = new("a.go", 1), new("a.go", 2)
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
                  headers={"X-Deck": "1", "Content-Type": "application/json"})
        r = c.getresponse()
        d = json.loads(r.read())
        c.close()
        return r.status, d

    def test_suggest_commit_only_for_open_threads(self):
        # thread_view's hint walks commits only for an open thread whose code changed.
        st = store.Store(self.repo)
        write(self.repo, "keep.go", "k1 edited\nk2\n")
        live = pin.live_targets(self.repo)
        tv = lambda: server.thread_view(self.repo, st.get(self.pinned), live["new"], live["old"],
                                        "tree", live, "")
        self.assertEqual(tv()["suggestCommit"], "worktree")
        st.apply({"op": "resolve", "thread": self.pinned, "kind": "code-change"}, "user")
        self.assertIsNone(tv()["suggestCommit"])

    def test_repin_auto_repins_orphans_and_publishes(self):
        q = self.srv.app.hub.subscribe()
        self.addCleanup(self.srv.app.hub.unsubscribe, q)
        self.assertEqual(self.post("/api/threads/repin-auto", {"wt": self.repo}),
                         (200, {"repinned": [self.orphan], "failed": []}))
        self.assertEqual(pin.pin_of(self.repo, store.Store(self.repo).get(self.orphan)), "pinned")
        self.assertEqual(q.get(timeout=2), {"type": "changed", "what": "threads", "wt": self.repo})
        self.assertEqual(self.post("/api/threads/repin-auto", {"wt": self.repo}), (200, {"repinned": [], "failed": []}))
        self.assertTrue(q.empty())


class ViewedServerTest(unittest.TestCase):
    """/api/graph, GET/POST /api/viewed, review fields in /api/diff, and
    the viewed/refs events."""

    def setUp(self):
        gitx.clear_caches()
        self.archive = tempfile.mkdtemp(prefix="deck-arch-")
        self._env = {k: os.environ.get(k) for k in ("DECK_ARCHIVE_DIR", "DECK_BASE")}
        os.environ["DECK_ARCHIVE_DIR"] = self.archive
        os.environ["DECK_BASE"] = "main"
        t = 1_700_000_000
        self.repo = make_repo({"a.go": "".join(f"line {i}\n" for i in range(1, 21)), "b.txt": "b\n",
                               ".gitignore": "/project\n"})
        main = gitx.head(self.repo)
        git(self.repo, "checkout", "-q", "-b", "feat")
        self.c1 = commit(self.repo, {"a.go": "top\n" + "".join(f"line {i}\n" for i in range(1, 21))},
                         "c1", when=t + 10)
        self.c2 = commit(self.repo, {"b.txt": "bee\n"}, "c2", when=t + 20)
        git(self.repo, "checkout", "-q", "-b", "side", main)
        self.s1 = commit(self.repo, {"s.txt": "s\n"}, "s1", when=t + 30)
        git(self.repo, "checkout", "-q", "feat")
        write(self.repo, "a.go", "edited\n")
        self.srv = server.make_server("127.0.0.1", 0, repo=self.repo, ui_dir=self.archive, poll=0.1)
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05},
                         daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        shutil.rmtree(self.archive, ignore_errors=True)
        for k, v in self._env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    req = ServerTest.req

    def q(self, route, **kw):
        from urllib.parse import urlencode
        kw.setdefault("wt", self.repo)
        return f"{route}?{urlencode(kw)}"

    def post(self, body, xvr=True):
        body = dict({"wt": self.repo, "mark": True, "client": "tab1", "view": {"mode": "head"}}, **body)
        return self.req("POST", "/api/viewed", body, xvr=xvr)

    def test_preview_limits(self):
        write(self.repo, "big.txt", "x" * (1024 * 1024 + 1))
        write(self.repo, "bin", "a\0b")
        rev = gitx.snapshot(self.repo)
        for path, message in (("big.txt", "1 MiB"), ("bin", "Binary")):
            status, data, _ = self.req("GET", self.q("/api/file", rev=rev, path=path, preview=1))
            self.assertEqual(status, 200)
            self.assertIn(message, data["reason"])
            self.assertNotIn("text", data)

    def test_graph_shape(self):
        st, g, _ = self.req("GET", self.q("/api/graph"))
        self.assertEqual(st, 200, g)
        for k in ("wt", "baseRef", "baseFound", "base", "head", "branch", "rev", "truncated",
                  "hidden", "baseRefs", "worktree", "nodes"):
            self.assertIn(k, g)
        self.assertEqual([n["sha"] for n in g["nodes"]], [self.c2, self.c1])
        self.assertEqual(g["branch"], "feat")
        self.assertEqual(g["baseRefs"], [{"name": "main", "kind": "branch"}])
        top = g["nodes"][0]
        self.assertEqual(top["refs"], [{"name": "HEAD", "kind": "head"}, {"name": "feat", "kind": "current"}])
        for k in ("sha", "short", "parents", "subject", "body", "author", "date", "aid", "merge", "refs", "units"):
            self.assertIn(k, top)
        u = top["units"][0]
        self.assertEqual(set(u), {"path", "oldPath", "status", "pid", "seen", "n", "rb", "via", "adopt"})
        self.assertEqual(u["path"], "b.txt")
        self.assertEqual([x["path"] for x in g["worktree"]["units"]], ["a.go"])
        self.assertTrue(g["worktreeChecked"])
        # a reload for moved refs skips the snapshot
        st, g2, _ = self.req("GET", self.q("/api/graph", uncommitted="0"))
        self.assertEqual(st, 200, g2)
        self.assertFalse(g2["worktreeChecked"])
        self.assertIsNone(g2["worktree"])
        self.assertEqual([n["sha"] for n in g2["nodes"]], [self.c2, self.c1])
        # an octopus merge has unknown units
        git(self.repo, "stash", "-q")
        git(self.repo, "checkout", "-q", "-b", "o1", "main")
        commit(self.repo, {"o1": "1\n"}, "o1")
        git(self.repo, "checkout", "-q", "feat")
        git(self.repo, "merge", "-q", "--no-ff", "-m", "oct", "side", "o1")
        st, g, _ = self.req("GET", self.q("/api/graph"))
        self.assertTrue(g["nodes"][0]["merge"])
        self.assertIsNone(g["nodes"][0]["units"])
        self.assertIsNone(g["worktree"])
        # a deleted worktree is 410
        wt2 = self.repo + "-gone"
        git(self.repo, "worktree", "add", "-q", "-b", "gone", wt2)
        shutil.rmtree(wt2)
        st, body, _ = self.req("GET", self.q("/api/graph", wt=wt2))
        self.assertEqual(st, 410, body)

    def test_post_viewed_validation(self):
        pid = "a" * 40
        st, _, _ = self.post({"keys": [{"path": "a.go", "pid": pid}]}, xvr=False)
        self.assertEqual(st, 403)
        for body, msg in (({"keys": []}, "keys must be a non-empty list"),
                          ({"keys": "x"}, "keys must be a non-empty list"),
                          ({"keys": [{"path": "", "pid": pid}]}, "bad path"),
                          ({"keys": [{"path": "a\0b", "pid": pid}]}, "bad path"),
                          ({"keys": [{"path": "a.go", "pid": "nope"}]}, "bad pid 'nope'"),
                          ({"keys": [{"path": "a.go", "pid": pid, "unit": "abc"}]}, "bad unit 'abc'"),
                          ({"keys": [{"path": "a.go", "pid": pid}], "view": {"mode": "x"}}, "bad view mode 'x'"),
                          ({"keys": [{"path": "a.go", "pid": pid}], "view": {"mode": "commits", "from": "abc"}},
                           "bad view end 'abc'"),
                          ({"keys": [{"path": "a.go", "pid": pid}], "client": "a b"}, "bad client"),
                          ({"keys": [{"path": "a.go", "pid": pid}], "mark": "yes"}, "mark must be true or false"),
                          ({"keys": [{"path": "a.go", "pid": pid, "unit": "f" * 40}]},
                           "unknown commit 'fffffff' (unit)"),
                          ({"keys": [{"path": f"p{i}", "pid": pid} for i in range(5001)]},
                           "too many keys (max 5000)")):
            st, d, _ = self.post(body)
            self.assertEqual((st, d.get("error")), (400, msg), body if len(str(body)) < 300 else msg)
        self.assertEqual(viewed.load(self.repo).rev, 0)
        # duplicates are written once, the entry with a unit winning
        st, d, _ = self.post({"keys": [{"path": "a.go", "pid": pid}, {"path": "a.go", "pid": pid, "unit": self.c1},
                                       {"path": "b.txt", "pid": "b:" + pid}]})
        self.assertEqual((st, d), (200, {"n0": 1, "rev": 2, "n": 2}))
        with open(viewed.log_path(gitx.git_common_dir(self.repo))) as f:
            evs = [json.loads(x) for x in f]
        self.assertEqual(evs[0]["ctx"]["unit"], self.c1)
        self.assertEqual(evs[0]["ctx"]["branch"], "feat")
        self.assertEqual(len(evs[0]["ctx"]["aid"]), 16)
        self.assertNotIn("core", evs[0]["ctx"])  # the pid is not c1's unit
        self.assertEqual(evs[1]["ctx"]["view"], "head")

    def test_diff_review_fields_and_get_viewed(self):
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head"))
        self.assertEqual(st, 200, d)
        self.assertEqual(d["viewedRev"], 0)
        a = {f["path"]: f for f in d["files"]}["a.go"]
        self.assertRegex(a["pid"], r"^[0-9a-f]{40}$")
        self.assertNotIn("core", a)
        self.assertEqual([p["unit"] for p in a["review"]["pieces"]], [self.c1])
        # one commit: one piece, its unit, the own key
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": self.c1}))
        r = d["files"][0]["review"]
        self.assertEqual(r["unit"], self.c1)
        self.assertEqual([(p["unit"], p["pid"]) for p in r["pieces"]], [(self.c1, r["pid"])])
        # mark it; GET /api/viewed has the same review facts as /api/diff
        st, res, _ = self.post({"keys": [{"path": "a.go", "pid": r["pid"], "unit": self.c1}],
                                "view": {"mode": "commits", "from": self.c1, "to": self.c1}})
        self.assertEqual(st, 200, res)
        for mode in ("head", "worktree"):
            st, d, _ = self.req("GET", self.q("/api/diff", mode=mode))
            st, v, _ = self.req("GET", self.q("/api/viewed", mode=mode))
            self.assertEqual(st, 200, v)
            self.assertEqual(v["rev"], 1)
            self.assertEqual(d["viewedRev"], 1)
            self.assertEqual(v["files"], [{"path": f["path"], "pid": f["pid"], "review": f["review"]}
                                          for f in d["files"]])
        head = {f["path"]: f["review"] for f in d["files"]}
        self.assertTrue(head["a.go"]["pieces"][-1]["seen"])  # c1's piece, newest first after worktree
        self.assertEqual(head["a.go"]["pieces"][0]["unit"], "worktree")
        # path=: no ids, no review
        st, d, _ = self.req("GET", self.q("/api/diff", mode="head", path="a.go"))
        self.assertNotIn("review", d["files"][0])
        self.assertNotIn("pid", d["files"][0])

    def test_diff_commits_with_worktree_ends(self):
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": "worktree", "to": self.c2}))
        self.assertEqual(st, 200, d)
        self.assertEqual((d["from"], d["to"]), (self.c2, "worktree"))  # literal, worktree newest
        self.assertEqual(d["base"], gitx.rev_parse(self.repo, self.c1))
        self.assertEqual({f["path"] for f in d["files"]}, {"a.go", "b.txt"})
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": "worktree", "to": "worktree"}))
        self.assertEqual((d["from"], d["to"], d["base"]), ("worktree", "worktree", self.c2))
        self.assertEqual([f["path"] for f in d["files"]], ["a.go"])
        self.assertEqual(d["files"][0]["review"]["unit"], "worktree")
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": self.s1, "to": self.c2}))
        self.assertEqual(st, 400)
        self.assertIn("is not on feat", d["error"])

    def test_unmerged_marked_with_to_worktree(self):
        git(self.repo, "checkout", "-q", "--", "a.go")
        git(self.repo, "checkout", "-q", "-b", "other", "main")
        commit(self.repo, {"b.txt": "other\n"}, "o")
        git(self.repo, "checkout", "-q", "feat")
        with self.assertRaises(subprocess.CalledProcessError):
            git(self.repo, "merge", "-q", "other")
        st, d, _ = self.req("GET", self.q("/api/diff", mode="commits", **{"from": self.c2, "to": "worktree"}))
        self.assertEqual(st, 200, d)
        self.assertEqual({f["path"]: f["status"] for f in d["files"]}["b.txt"], "unmerged")

    def test_sse_viewed_and_refs_events(self):
        from urllib.parse import quote
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        s.sendall(f"GET /api/events?wt={quote(self.repo)} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
        buf = b""

        def events():
            return [json.loads(l[6:]) for l in buf.decode().splitlines() if l.startswith("data: ")]

        def read_until(pred, deadline=5):
            nonlocal buf
            end = time.monotonic() + deadline
            while time.monotonic() < end:
                hit = [e for e in events() if pred(e)]
                if hit:
                    return hit
                try:
                    chunk = s.recv(4096)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
            self.fail(f"no matching event in {buf!r}")

        try:
            hello = read_until(lambda e: e["type"] == "hello")[0]
            self.assertEqual(hello["viewedRev"], 0)
            pid = "a" * 40
            st, res, _ = self.post({"keys": [{"path": "a.go", "pid": pid}]})
            self.assertEqual(res["rev"], 1)
            ev = read_until(lambda e: e.get("what") == "viewed")[0]
            self.assertEqual(ev, {"type": "changed", "what": "viewed", "rev": 1, "from": 1,
                                  "client": "tab1", "keys": [["a.go", pid, "mark"]]})
            # another process's append arrives through the poll, with its keys
            viewed.append(None, "unmark", [{"path": "b.txt", "pid": pid}], lambda k: {},
                          common=gitx.git_common_dir(self.repo))
            ev = read_until(lambda e: e.get("what") == "viewed" and e["rev"] == 2)[0]
            self.assertEqual(ev["keys"], [["b.txt", pid, "unmark"]])
            self.assertNotIn("client", ev)
            time.sleep(0.4)
            read_until(lambda e: e["type"] == "hello")
            self.assertEqual(len([e for e in events() if e.get("what") == "viewed"]), 2)  # each rev once
            git(self.repo, "tag", "x1")
            read_until(lambda e: e.get("what") == "refs")
            n = len([e for e in events() if e.get("what") == "refs"])
            git(self.repo, "update-ref", "refs/remotes/origin/feat", self.c1)
            read_until(lambda e: len([x for x in events() if x.get("what") == "refs"]) > n)
        finally:
            s.close()


    def test_sse_viewed_gap_is_replayed(self):
        # An event that does not follow on from what the stream sent (another
        # process's append the poll has not seen yet, or writers publishing
        # out of order) goes out as a replay from the log.
        from urllib.parse import quote
        self.srv.app.poll = 30  # no poll during the test
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        s.sendall(f"GET /api/events?wt={quote(self.repo)} HTTP/1.1\r\nHost: x\r\n\r\n".encode())
        buf = b""

        def events():
            return [json.loads(l[6:]) for l in buf.decode().splitlines() if l.startswith("data: ")]

        def read_until(pred, deadline=5):
            nonlocal buf
            end = time.monotonic() + deadline
            while time.monotonic() < end:
                hit = [e for e in events() if pred(e)]
                if hit:
                    return hit
                try:
                    chunk = s.recv(4096)
                except socket.timeout:
                    continue
                if not chunk:
                    break
                buf += chunk
            self.fail(f"no matching event in {buf!r}")

        pid = "a" * 40
        common = gitx.git_common_dir(self.repo)
        try:
            read_until(lambda e: e["type"] == "hello")
            viewed.append(None, "mark", [{"path": "x.go", "pid": pid}], lambda k: {}, common=common)
            st, res, _ = self.post({"keys": [{"path": "a.go", "pid": pid}]})
            self.assertEqual((res["n0"], res["rev"]), (2, 2))
            ev = read_until(lambda e: e.get("what") == "viewed")[0]
            self.assertEqual((ev["from"], ev["rev"]), (1, 2))
            self.assertEqual(ev["keys"], [["x.go", pid, "mark"], ["a.go", pid, "mark"]])
            self.assertNotIn("client", ev)  # mixed writers: every page applies it
            # rev 4 published before rev 3: 3 is in the replay, and its own
            # late event is not sent again
            viewed.append(None, "mark", [{"path": "y.go", "pid": pid}], lambda k: {}, common=common)
            viewed.append(None, "mark", [{"path": "z.go", "pid": pid}], lambda k: {}, common=common)
            self.srv.app.hub.publish({"type": "changed", "what": "viewed", "rev": 4, "from": 4,
                                      "client": "tab9", "keys": [["z.go", pid, "mark"]]})
            self.srv.app.hub.publish({"type": "changed", "what": "viewed", "rev": 3, "from": 3,
                                      "client": "tab8", "keys": [["y.go", pid, "mark"]]})
            ev = read_until(lambda e: e.get("what") == "viewed" and e["rev"] == 4)[0]
            self.assertEqual(ev["from"], 3)
            self.assertEqual([k[0] for k in ev["keys"]], ["y.go", "z.go"])
            time.sleep(0.3)
            read_until(lambda e: e["type"] == "hello")
            self.assertEqual([e["rev"] for e in events() if e.get("what") == "viewed"], [2, 4])
        finally:
            s.close()


class CommitRangeTest(unittest.TestCase):
    """commit_range / commits_view with worktree ends and unrelated commits."""

    def setUp(self):
        self._base = os.environ.get("DECK_BASE")
        os.environ["DECK_BASE"] = "main"
        self.repo = make_repo({"x.txt": "x\n"})
        git(self.repo, "checkout", "-q", "-b", "feat")
        self.c1 = commit(self.repo, {"a": "1\n"})
        git(self.repo, "checkout", "-q", "-b", "s")
        self.s1 = commit(self.repo, {"s": "1\n"})
        git(self.repo, "checkout", "-q", "feat")
        self.c2 = commit(self.repo, {"b": "1\n"})
        git(self.repo, "merge", "-q", "--no-ff", "-m", "M", "s")
        self.m = gitx.head(self.repo)

    def tearDown(self):
        if self._base is None:
            os.environ.pop("DECK_BASE", None)
        else:
            os.environ["DECK_BASE"] = self._base

    def test_discussion_on_merged_commit_parent(self):
        # The parent of the side commit predates this branch's merge base.
        git(self.repo, "branch", "-f", "main", self.c2)
        for side, path, src in (("old", "a", self.c1), ("new", "s", self.s1)):
            a = server.capture_for(self.repo, path, None, side, self.s1, self.c1, "file", self.s1)
            self.assertEqual(a["src"], src)
        with self.assertRaisesRegex(server.ApiError, "Base does not match"):
            server.capture_for(self.repo, "a", None, "old", self.s1, self.c2, "file", self.s1)

    def test_siblings_are_refused(self):
        with self.assertRaisesRegex(server.ApiError, "are not on one line of history") as cm:
            server.commit_range(self.repo, self.s1, self.c2)
        self.assertEqual(cm.exception.code, 400)
        self.assertEqual(server.commit_range(self.repo, self.m, self.s1), (self.s1, self.m))

    def test_worktree_ends(self):
        W = gitx.WORKTREE
        self.assertEqual(server.commit_range(self.repo, self.c1, W), (self.c1, W))
        self.assertEqual(server.commit_range(self.repo, W, self.c1), (self.c1, W))
        self.assertEqual(server.commit_range(self.repo, self.s1, W), (self.s1, W))
        write(self.repo, "a", "2\n")
        frm, to, base, target = server.commits_view(self.repo, W, W)
        self.assertEqual((frm, to, base), (W, W, self.m))
        self.assertEqual(target, gitx.snapshot(self.repo))
        frm, to, base, target = server.commits_view(self.repo, self.c2, W)
        self.assertEqual(base, self.c1)

    def test_concurrent_snapshots_share_one_more_add(self):
        from unittest import mock
        real, adds, gate = gitx.run, [], threading.Event()

        def slow(wt, args, **kw):
            if args[:2] == ["add", "-A"]:
                adds.append(1)
                gate.wait(2)
            return real(wt, args, **kw)
        out = []
        with mock.patch.object(gitx, "run", slow):
            ts = [threading.Thread(target=lambda: out.append(gitx.snapshot(self.repo))) for _ in range(4)]
            for t in ts:
                t.start()
            time.sleep(0.3)
            gate.set()
            for t in ts:
                t.join(5)
        self.assertEqual(len(adds), 2)  # the one running, and one for all who came during it
        self.assertEqual(len(set(out)), 1)
        self.assertEqual(len(out), 4)


if __name__ == "__main__":
    unittest.main()
