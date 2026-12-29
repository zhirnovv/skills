import json
import unittest
from pathlib import Path

from deck import context, gitx, store
from deck.tests.test_gitx import commit, git, make_repo, write


GOOD = {"title": "Overlays", "summary": "Adds dialogs.",
        "added": [{"title": "Dialog", "text": "Asks first.", "code": "src/d.js#dialog",
                   "uses": [{"title": "Look", "text": "Colours.", "code": "src/d.css"}]}],
        "attention": [{"title": "Unsafe text", "text": "Clean it first."}], "next": ["Menus."]}


class ContextTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"src/d.js": "function dialog() {}\n", "src/d.css": "x"})
        self.path = Path(self.wt, context.NAME)

    def problems(self, **change):
        with self.assertRaises(ValueError) as cm:
            context.save(self.wt, json.dumps({**GOOD, **change}))
        self.assertFalse(self.path.exists())
        return str(cm.exception)

    def test_save_read_and_ignore(self):
        self.assertIsNone(context.read(self.wt)["overview"])
        self.assertFalse(self.path.parent.exists())
        index = git(self.wt, "write-tree")
        context.save(self.wt, json.dumps(GOOD))
        self.assertEqual(context.read(self.wt)["overview"], GOOD)
        exclude = Path(self.wt, ".git/info/exclude")
        before = exclude.read_text()
        context.save(self.wt, json.dumps(GOOD))
        self.assertEqual(before, exclude.read_text())
        self.assertEqual(index, git(self.wt, "write-tree"))
        write(self.wt, "project/materials/raw", "raw")
        write(self.wt, "project/unrelated", "public")
        self.assertEqual(git(self.wt, "ls-files", "--others", "--exclude-standard"), "project/unrelated\n")
        self.assertEqual(sorted(p.name for p in self.path.parent.iterdir()), ["context.json", "materials", "unrelated"])

    def test_rules(self):
        item = GOOD["added"][0]
        for change, said in (
            ({"title": ""}, "title is empty"),
            ({"summary": "x" * 201}, "Cut it to 200"),
            ({"summary": "a " * 90, "next": ["b " * 40] * 2}, "Cut it to 120: drop"),
            ({"added": [item] * 5}, "Keep the 4"),
            ({"attention": [{"title": "A"}]}, "attention[0] needs a text"),
            ({"added": [{"title": "A", "text": "B"}]}, "added[0] needs a code link"),
            ({"added": [{**item, "code": "src/d.js#gone"}]}, "gone isn't in src/d.js"),
            ({"added": [{**item, "code": "src/no.js"}]}, "src/no.js doesn't exist"),
            ({"added": [{**item, "code": "src/d.js#L4"}]}, "instead of a line"),
            ({"added": [{**item, "code": "../x"}]}, "from the repo root"),
            ({"added": [{**item, "text": "[See](src/d.js)"}]}, "Use code or page for links"),
            ({"added": [{**item, "uses": [{**item, "uses": [{**item, "uses": [item]}]}]}]}, "too deep"),
            ({"added": [{**item, "page": "plan.md"}]}, "unknown field 'page'"),
            ({"attention": [{**item, "page": "plan.md"}]}, "has code and page"),
            ({"attention": [{"title": "A", "text": "B", "page": "plan.md"}]}, "plan.md isn't in project/materials/"),
            ({"attention": [{"title": "A", "text": "B", "page": "../plan.md"}]}, "name of a file"),
            ({"timeline": []}, "unknown field 'timeline'"),
            ({"next": "Menus"}, "next must be a list"),
        ):
            with self.subTest(said):
                self.assertIn(said, self.problems(**change))
        said = self.problems(title="", summary="")
        self.assertIn("title is empty", said)
        self.assertIn("summary is empty", said)
        with self.assertRaises(ValueError):
            context.save(self.wt, "[" * 60000)

    def test_attention_can_open_a_page(self):
        write(self.wt, "project/materials/plan.md", "# Plan")
        data = {**GOOD, "attention": [{"title": "Your choice", "text": "Two ways.", "page": "plan.md"}]}
        context.save(self.wt, json.dumps(data))
        self.assertEqual(context.read(self.wt)["overview"], data)
        Path(self.wt, "project/materials/plan.md").unlink()
        self.assertIn("plan.md isn't in", context.check(data, self.wt)[0])

    def test_proof_of_an_addition(self):
        write(self.wt, "project/materials/p.md", "# P")
        data = json.loads(json.dumps(context.EXAMPLE))
        data["attention"], data["added"] = [], [{**data["added"][0], "code": "src/d.js", "proof": "p.md", "uses": []}]
        self.assertEqual(context.check(data, self.wt), [])
        data["added"][0]["proof"] = "gone.md"
        self.assertIn("added[0].proof: gone.md isn't in", context.check(data, self.wt)[0])

    def test_example_follows_its_own_rules(self):
        self.assertEqual(context.check(context.EXAMPLE), [])

    def test_old_text_until_replaced(self):
        write(self.wt, context.OLD, "Keep checkout fast.")
        self.assertEqual(context.read(self.wt)["text"], "Keep checkout fast.")
        context.save(self.wt, json.dumps(GOOD))
        self.assertEqual(context.read(self.wt)["text"], "")
        self.path.write_text("{")
        self.assertIn("can't be read", context.read(self.wt)["problem"])

    def test_starts_empty_and_only_once(self):
        self.assertTrue(context.start(self.wt))
        self.assertEqual(json.loads(Path(self.wt, context.NAME).read_text()), context.EMPTY)
        self.assertEqual(set(context.EMPTY), set(context.EXAMPLE))
        self.assertEqual(context.read(self.wt), {"overview": None, "text": "", "problem": None, "updated": None})
        self.assertEqual(gitx.run(self.wt, ["status", "--porcelain"]), "")
        context.save(self.wt, context.merge(self.wt, '{"title": "A", "summary": "B."}'))
        self.assertFalse(context.start(self.wt))
        self.assertEqual(context.read(self.wt)["overview"], {"title": "A", "summary": "B."})

    def test_start_keeps_older_text(self):
        write(self.wt, context.OLD, "Keep checkout fast.")
        self.assertFalse(context.start(self.wt))
        self.assertEqual(context.read(self.wt)["text"], "Keep checkout fast.")

    def test_local_to_worktree(self):
        context.save(self.wt, json.dumps(GOOD))
        other = Path(self.wt, "other")
        git(self.wt, "worktree", "add", "-q", "-b", "topic", str(other))
        self.assertIsNone(context.read(str(other))["overview"])

    def test_no_symlink_reads_or_tracked_writes(self):
        self.path.parent.mkdir()
        self.path.symlink_to("../src/d.js")
        for call in (lambda: context.read(self.wt), lambda: context.save(self.wt, json.dumps(GOOD))):
            with self.assertRaises(store.StoreError):
                call()
        self.path.unlink()
        commit(self.wt, {context.NAME: "existing"})
        with self.assertRaises(store.StoreError):
            context.save(self.wt, json.dumps(GOOD))

    def test_notes_do_not_change_or_leak_into_messages(self):
        sha = commit(self.wt, {}, "Choice\n\nPlain\x1fbody")
        git(self.wt, "notes", "--ref=other", "add", "-m", "private", sha)
        git(self.wt, "config", "notes.displayRef", "refs/notes/other")
        git(self.wt, "notes", "--ref=deck", "add", "-m", "Reason\n\nMore\x1ftext", sha)
        commit(self.wt, {}, "Next")
        nodes, _, _ = gitx.graph(self.wt, None)
        self.assertEqual([n["note"] for n in nodes], ["", "Reason\n\nMore\x1ftext", ""])
        self.assertEqual(nodes[1]["body"], "Plain\x1fbody")
        self.assertEqual(nodes[1]["subject"], "Choice")
        git(self.wt, "notes", "--ref=deck", "remove", sha)
        self.assertFalse(any(n["note"] for n in gitx.graph(self.wt, None)[0]))
