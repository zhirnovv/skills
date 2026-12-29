import io
import os
import unittest
import zipfile
from pathlib import Path

from deck import store
from deck.artifacts import MAX_SIZE, archived, artifacts, carry, export, media_file, move_artifact
from deck.context import prepare
from deck.tests.test_gitx import commit, git, make_repo


class ArtifactTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"src": "original"})
        self.folder = Path(self.wt, "project/materials")

    def test_archive_conflicts_and_isolation(self):
        prepare(self.wt)
        doc = self.folder / "page.md"
        doc.write_text("# Old")
        revision = artifacts(self.wt, doc.name)["revision"]
        with self.assertRaises(store.StateError):
            move_artifact(self.wt, doc.name, "stale", False)
        move_artifact(self.wt, doc.name, revision, False)
        self.assertFalse(doc.exists())
        self.assertEqual(artifacts(self.wt), [])
        self.assertEqual(archived(self.wt)[0]["title"], "Old")
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")
        other = Path(self.wt, "other")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        self.assertEqual(archived(str(other)), [])
        doc.write_text("# New")
        with self.assertRaises(store.StateError):
            move_artifact(self.wt, doc.name, revision, True)
        with self.assertRaises(store.StateError):
            move_artifact(self.wt, doc.name, artifacts(self.wt)[0]["revision"], False)
        self.assertEqual(doc.read_text(), "# New")
        self.assertEqual(archived(self.wt)[0]["title"], "Old")

    def test_archive_rejects_indirect_paths(self):
        prepare(self.wt)
        doc = self.folder / "file.md"
        doc.write_text("# Local")
        revision = artifacts(self.wt)[0]["revision"]
        (self.folder / ".archive").symlink_to(self.wt)
        with self.assertRaises(store.StoreError):
            move_artifact(self.wt, doc.name, revision, False)
        self.assertTrue(doc.exists())
        self.assertFalse(Path(self.wt, doc.name).exists())
        (self.folder / ".archive").unlink()
        (self.folder / "link.md").symlink_to(doc.name)
        for name in ["../file.md", "link.md", ".order", "nested/file.md", None]:
            with self.assertRaises(store.StoreError):
                move_artifact(self.wt, name, revision, False)
        self.assertTrue(doc.exists())
        self.assertEqual(archived(self.wt), [])

    def test_local_discovery_and_snapshot(self):
        self.assertEqual(artifacts(self.wt), [])
        self.assertFalse(self.folder.exists())
        prepare(self.wt)
        old = self.folder / "old.md"
        old.write_text("# First report\nBody")
        os.utime(old, (1, 1))
        html = self.folder / "new #1.html"
        body = "<title>Code &amp; tests</title><script>1</script>"
        html.write_text("<!-- deck-commit: 1a2b3c4 -->\n" + body)
        listing = artifacts(self.wt)
        self.assertEqual([a["title"] for a in listing], ["Code & tests", "First report"])
        self.assertNotIn("text", listing[0])
        self.assertEqual(artifacts(self.wt, html.name)["text"], body)
        self.assertEqual(listing[0]["commit"], "1a2b3c4")
        self.assertEqual(git(self.wt, "status", "--porcelain"), "")
        other = Path(self.wt, "second")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        prepare(str(other))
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

    def test_media_moves_with_its_page(self):
        prepare(self.wt)
        media = self.folder / "media"
        media.mkdir()
        (media / "a b.png").write_bytes(b"picture")
        (media / "same.png").write_bytes(b"same")
        (media / "mine.png").write_bytes(b"theirs")
        (self.folder / "p.md").write_text("# P\n\n![A](media/a%20b.png) ![Gone](media/gone.png)\n")
        self.assertEqual(media_file(self.wt, "a b.png"), ("image/png", b"picture"))
        out = io.BytesIO()
        export(self.wt, out)
        with zipfile.ZipFile(out) as z:
            self.assertEqual(sorted(z.namelist()), ["media/a b.png", "p.md"])
        out = io.BytesIO()
        export(self.wt, out, "p.md", styled=True)
        self.assertIn(b"data:image/png;base64,cGljdHVyZQ==", out.getvalue())
        other = Path(self.wt, "other")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        prepare(str(other))
        there = other / "project/materials/media"
        there.mkdir()
        (there / "mine.png").write_bytes(b"mine")
        (there / "same.png").write_bytes(b"same")
        result = carry(str(other), self.wt)
        self.assertEqual((result["copied"], result["same"], result["differs"]),
                         (["p.md", "media/a b.png"], ["media/same.png"], ["media/mine.png"]))
        self.assertEqual((there / "mine.png").read_bytes(), b"mine")
        self.assertEqual((there / "a b.png").read_bytes(), b"picture")

    def test_media_reads_only_local_pictures_and_recordings(self):
        prepare(self.wt)
        media = self.folder / "media"
        media.mkdir()
        (media / "x.svg").write_text("<svg/>")
        (media / "x.html").write_text("x")
        (media / ".x.png").write_text("x")
        (media / "link.png").symlink_to("../../../src")
        os.link(Path(self.wt, "src"), media / "hard.png")
        for name in ("x.svg", "x.html", ".x.png", "link.png", "hard.png", "../media/x.png", "none.png", "", None):
            with self.subTest(name=name), self.assertRaises(FileNotFoundError):
                media_file(self.wt, name)
        (media / "ok.png").write_text("x")
        git(self.wt, "add", "-f", "project/materials/media/ok.png")
        with self.assertRaises(FileNotFoundError):
            media_file(self.wt, "ok.png")  # tracked: not private work

    def test_retired_kinds_keep_their_name(self):
        prepare(self.wt)
        (self.folder / "old.md").write_text("<!-- deck-kind: contract -->\n# Old")
        page = artifacts(self.wt, "old.md")
        self.assertEqual((page["label"], page["text"]), ("Contract", "# Old"))

    def test_reading_order_is_optional_local_metadata(self):
        prepare(self.wt)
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
        prepare(self.wt)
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
        from deck.templates import render
        prepare(self.wt)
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
        inside = '<deck-diagram>\n<script type="application/json">\n{"columns": [[{"id": "a", "href": "why.md"}]]}\n</script>\n</deck-diagram>\n'
        (self.folder / "mixed.md").write_text("# Mixed\n\n" + inside + "\n```html\n" + inside.replace("why.md", "unused.md") + "```\n")
        self.assertEqual({i["name"]: i["links"] for i in artifacts(self.wt) if "links" in i},
                         {"app.html": ["why.md", "trace.html"], "map.html": ["why.md"], "mixed.md": ["why.md"]})

    def test_reject_symlink_root(self):
        prepare(self.wt)
        self.folder.rmdir()
        self.folder.symlink_to(self.wt)
        with self.assertRaises(store.StoreError):
            artifacts(self.wt)
        with self.assertRaises(store.StoreError):
            prepare(self.wt)


class CarryTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"src": "original"})
        self.other = os.path.join(self.wt, "topic")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", self.other)
        prepare(self.wt)

    def put(self, wt, **files):
        folder = Path(wt, "project/materials")
        folder.mkdir(parents=True, exist_ok=True)
        for name, text in files.items():
            (folder / (name + ".md")).write_text(text)

    def read(self, wt, name):
        return Path(wt, "project/materials", name).read_text()

    def shelve(self, wt, name):
        move_artifact(wt, name, artifacts(wt, name)["revision"], False)

    def test_new_worktree_gets_a_copy_in_the_same_order(self):
        self.put(self.wt, overview="# Overview", design="# Design", loose="# Loose")
        self.put(self.wt, gone="# Old plan")
        self.shelve(self.wt, "gone.md")
        Path(self.wt, "project/materials/.order").write_text("overview.md\ndesign.md\n")
        result = carry(self.other, self.wt)
        self.assertEqual(sorted(result["copied"]), ["design.md", "loose.md", "overview.md"])
        self.assertEqual([a.get("step") for a in artifacts(self.other)], [1, 2, None])
        self.assertEqual(artifacts(self.other)[0]["name"], "overview.md")
        self.assertEqual(git(self.other, "status", "--porcelain"), "")
        self.assertEqual(sorted(carry(self.other, self.wt)["same"]), ["design.md", "loose.md", "overview.md"])

    def test_merge_reports_what_needs_a_decision_and_overwrites_nothing(self):
        self.put(self.wt, overview="# Main", plan="# Plan", retired="# Retired")
        Path(self.wt, "project/materials/.order").write_text("overview.md\n")
        carry(self.other, self.wt)
        self.put(self.other, overview="# Branch", spec="# Spec")
        Path(self.other, "project/materials/.order").write_text("overview.md\nspec.md\n")
        self.shelve(self.other, "plan.md")
        self.shelve(self.wt, "retired.md")
        result = carry(self.wt, self.other)
        self.assertEqual(result["copied"], ["spec.md"])
        self.assertEqual(result["differs"], ["overview.md"])
        self.assertEqual(result["archivedHere"], ["retired.md"])
        self.assertEqual(result["archivedThere"], ["plan.md"])
        self.assertEqual(self.read(self.wt, "overview.md"), "# Main")
        self.assertEqual(self.read(self.wt, ".order"), "overview.md\nspec.md\n")

    def test_refuses_other_repos_itself_and_unknown_paths(self):
        stranger = make_repo({"x": "y"})
        for source in (stranger, self.wt, os.path.join(self.wt, "project"), "/nowhere/at/all"):
            with self.subTest(source=source), self.assertRaises(store.StoreError):
                carry(self.wt, source)

    def test_tracked_material_is_refused_not_written(self):
        self.put(self.other, spec="# Local")
        Path(self.wt, "project/materials/spec.md").write_text("# Tracked")
        git(self.wt, "add", "-f", "project/materials/spec.md")
        with self.assertRaises(store.StoreError):
            carry(self.wt, self.other)
        self.assertEqual(self.read(self.wt, "spec.md"), "# Tracked")
