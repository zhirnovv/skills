import contextlib
import io
import json
import unittest
from unittest import mock

from deck import cli, gitx, reasons, store
from deck.tests.test_gitx import commit, git, make_repo


class ReasonsTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"a": "1\n", "b": "1\n"})
        git(self.wt, "switch", "-qc", "topic")
        self.one = commit(self.wt, {"a": "2\n"}, "one")
        self.two = commit(self.wt, {"b": "2\n"}, "two")
        self.three = commit(self.wt, {"c": "3\n"}, "three")

    def deck(self, *args, stdin=None, rc=0):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), \
                mock.patch("sys.stdin", io.StringIO(stdin or "")):
            self.assertEqual(cli.main(["--wt", self.wt, "--base", "main", *args]), rc, err.getvalue())
        return out.getvalue() + err.getvalue()

    def test_set_replace_drop(self):
        self.assertIn("No reason", self.deck("note", self.one))
        self.deck("note", self.one, "Because it was slow.")
        self.assertIn("Because it was slow.", self.deck("note", "HEAD~2"))
        self.assertIn("Because it was slow.\nAdd --replace", self.deck("note", self.one, "Other", rc=1))
        self.assertIn("It was: Because it was slow.", self.deck("note", self.one, "-", "--replace", stdin="Shorter.\n"))
        self.assertEqual(reasons.get(self.wt, self.one), "Shorter.")
        self.assertIn("Cut it to 240", self.deck("note", self.two, "x" * 241, rc=1))
        self.deck("note", self.two, " ", rc=1)
        self.deck("note", "nope", "Why", rc=1)
        self.assertIn("Shorter.", self.deck("note"))
        self.deck("note", self.one, "--drop")
        self.assertEqual(reasons.get(self.wt, self.one), "")

    def test_carry_after_a_rewrite(self):
        for sha, why in ((self.one, "Why one"), (self.two, "Why two"), (self.three, "Why three")):
            reasons.put(self.wt, sha, why)
        git(self.wt, "branch", "backup")
        # one is reworded; two and three become one commit
        git(self.wt, "reset", "-q", "--hard", "main")
        git(self.wt, "cherry-pick", self.one)
        git(self.wt, "commit", "-q", "--amend", "-m", "One, better")
        git(self.wt, "cherry-pick", "-n", self.two, self.three)
        git(self.wt, "commit", "-qm", "two and three")
        out = self.deck("note", "--carry", "backup")
        self.assertIn("carried", out)
        self.assertIn("Why two", out)
        self.assertIn("Why three", out)
        self.assertEqual([c["reason"] for c in reasons.commits(self.wt)], ["Why one", ""])
        again = reasons.carry(self.wt, "backup")
        self.assertEqual((len(again["carried"]), len(again["left"])), (1, 2))
        self.assertEqual(reasons.get(self.wt, self.one), "Why one")

    def test_now(self):
        out = self.deck()
        self.assertIn("topic  3 commits since main", out)
        self.assertIn("no overview", out)
        self.assertIn("3 commits have no reason", out)
        self.deck("context", "--save", stdin=json.dumps({"title": "Faster", "summary": "Makes it fast.", "next": ["Ship."]}))
        self.deck("context", "--set", stdin='{"next": null, "keep": ["No cache."]}')
        self.assertIn("unknown field", self.deck("context", "--set", stdin='{"x": 1}', rc=1))
        for c in reasons.commits(self.wt):
            reasons.put(self.wt, c["sha"], "Why " + c["subject"])
        out = self.deck()
        self.assertNotIn("To do", out)
        self.assertNotIn("Ship.", out)
        self.assertIn("Must stay true: No cache.", out)
        self.assertIn("Why three", out)
        data = json.loads(self.deck("--json"))
        self.assertEqual((data["overview"]["title"], data["behind"], data["todo"]), ("Faster", 0, []))

    def test_no_commits_yet(self):
        git(self.wt, "switch", "-q", "main")
        self.assertIn("0 commits", self.deck())
        self.assertEqual(self.deck("note").strip(), "No commits on this branch")
