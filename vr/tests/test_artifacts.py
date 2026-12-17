import os
import unittest
from pathlib import Path

from vr import store
from vr.artifacts import MAX_SIZE, artifacts
from vr.context import context
from vr.tests.test_gitx import commit, git, make_repo


class ArtifactTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"src": "original"})
        self.folder = Path(self.wt, "project/materials")

    def test_local_discovery_and_snapshot(self):
        self.assertEqual(artifacts(self.wt), [])
        self.assertFalse(self.folder.exists())
        context(self.wt, init=True)
        old = self.folder / "old.md"
        old.write_text("# First report\nBody")
        os.utime(old, (1, 1))
        html = self.folder / "new #1.html"
        body = "<title>Code &amp; tests</title><script>1</script>"
        html.write_text("<!-- vr-commit: 1a2b3c4 -->\n" + body)
        listing = artifacts(self.wt)
        self.assertEqual([a["title"] for a in listing], ["Code & tests", "First report"])
        self.assertNotIn("text", listing[0])
        self.assertEqual(artifacts(self.wt, html.name)["text"], body)
        self.assertEqual(listing[0]["commit"], "1a2b3c4")
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")
        other = Path(self.wt, "second")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        context(str(other), init=True)
        self.assertEqual(artifacts(str(other)), [])
        html.unlink()
        with self.assertRaises(FileNotFoundError):
            artifacts(self.wt, html.name)

    def test_no_raw_tracked_unignored_or_indirect_reads(self):
        commit(self.wt, {"project/materials/tracked.md": "# tracked"})
        (self.folder / "local.md").write_text("# Pending")
        self.assertEqual(artifacts(self.wt), [])
        # A repo can include tracked material and locally ignore everything else.
        (Path(self.wt) / ".git/info/exclude").write_text("/project/materials/\n")
        self.assertEqual([a["name"] for a in artifacts(self.wt)], ["local.md"])
        (self.folder / "local.md").unlink()
        (self.folder / ".private.md").write_text("ignored")
        (self.folder / "raw.csv").touch()
        (self.folder / "nested.md").mkdir()
        (self.folder / "binary.md").write_bytes(b"\x00")
        (self.folder / "link.md").symlink_to("../../src")
        os.link(Path(self.wt, "src"), self.folder / "hard.md")
        os.mkfifo(self.folder / "pipe.md")
        with (self.folder / "huge.html").open("wb") as f:
            f.truncate(MAX_SIZE + 1)
        self.assertEqual(artifacts(self.wt), [])
        for name in ("../other.md", "/etc/test.md", "sub/page.md", "a\\b.md", ".private.md",
                     "raw.csv", "tracked.md", "link.md", "hard.md", "nested.md", "pipe.md", "huge.html"):
            with self.subTest(name=name), self.assertRaises((FileNotFoundError, store.StoreError)):
                artifacts(self.wt, name)

    def test_reading_order_is_optional_local_metadata(self):
        context(self.wt, init=True)
        for i, name in enumerate(["start.md", "two parts.html", "older.md", "new.md"]):
            path = self.folder / name
            path.write_text("Body")
            os.utime(path, (i+1, i+1))

        def names():
            return [item["name"] for item in artifacts(self.wt)]

        original = names()
        revision = artifacts(self.wt, "start.md")["revision"]
        order = self.folder / ".order"
        order.write_text("start.md\r\n\n../src\ntwo parts.html\nstart.md\nmissing.md\n")
        self.assertEqual(names(), ["start.md", "two parts.html", "new.md", "older.md"])
        self.assertEqual(artifacts(self.wt)[0]["revision"], revision)
        with self.assertRaises(store.StoreError):
            artifacts(self.wt, ".order")
        order.rename(self.folder / "order.txt")
        order.symlink_to("order.txt")
        self.assertEqual(names(), original)
        order.unlink()
        os.link(self.folder / "order.txt", order)
        self.assertEqual(names(), original)
        order.unlink()
        order.write_text("start.md")
        (self.folder / "start.md").write_text("Updated")
        self.assertNotEqual(artifacts(self.wt)[0]["revision"], revision)
        (self.folder / "start.md").unlink()
        self.assertEqual(names(), original[:-1])

    def test_links_are_derived_from_visible_siblings_and_refresh_on_edit(self):
        context(self.wt, init=True)
        one = self.folder / "one.md"
        two = self.folder / "two #1.html"
        two.write_text("<title>Two</title>")
        other = self.folder / "other.md"
        other.write_text("# Other")
        (self.folder / "indirect.md").symlink_to(other)
        one.write_text("# One\n" + "x" * 5000 + """
[actual](./two%20%231.html) and [duplicate](two%20%231.html)
[self](one.md) [missing](missing.md) [link](indirect.md)
[external](https://example.org/other.md) [escape](../other.md)
[encoded](..%2Fother.md) [invalid](%FF.md)
`[example](other.md)` and \\[escaped](other.md)
~~~md
[example](other.md)
~~~
""")

        def links():
            item = next(i for i in artifacts(self.wt) if i["name"] == one.name)
            return item.get("links", [])

        self.assertEqual(links(), [two.name])
        two.unlink()
        self.assertEqual(links(), [])
        two.write_text("Restored")
        self.assertEqual(links(), [two.name])
        one.write_text("[new](other.md)")
        self.assertEqual(links(), [other.name])

    def test_nested_diagram_and_module_references(self):
        from vr.templates import render
        context(self.wt, init=True)
        for name in ("why.md", "trace.html", "unused.md"):
            (self.folder / name).write_text("Test")
        sub = {"title": "Zoom", "columns": [[{"id": "a"}], [{"id": "b"}]],
               "links": [{"from": "a", "to": "b", "label": "Reads", "href": "./trace.html"}]}
        diagram = {"title": "Root", "columns": [[{"id": "app", "inside": sub, "href": "why.md",
                                                  "code": "[ignore](unused.md)"}]]}
        (self.folder / "app.html").write_text(render("diagram", diagram))
        module = {"title": "Map", "module": "src",
                  "parts": [{"id": "a", "file": "a.py", "href": "why.md"}]}
        (self.folder / "map.html").write_text(render("map", module))
        (self.folder / "broken.html").write_text(
            '<!-- deck-kind: diagram --><script type="application/json" id="diagram">{"href":</script>')
        self.assertEqual({i["name"]: i["links"] for i in artifacts(self.wt) if "links" in i},
                         {"app.html": ["why.md", "trace.html"], "map.html": ["why.md"]})

    def test_reject_symlink_root(self):
        context(self.wt, init=True)
        self.folder.rmdir()
        self.folder.symlink_to(self.wt)
        with self.assertRaises(store.StoreError):
            artifacts(self.wt)
        with self.assertRaises(store.StoreError):
            context(self.wt, init=True)
