import os
import unittest

from deck import anchor, gitx
from deck.tests.test_gitx import commit, git, make_repo, write

BASE = "".join(f"line{i}\n" for i in range(1, 21))  # line1..line20
DUP2 = "h\n" + "ctx1\nctx2\nctx3\nvalue: 1\nctx4\nctx5\nctx6\n" * 2  # value at 5 and 12, same context
DUP = "a\nif err != nil {\n\treturn err\n}\nb\nif err != nil {\n\treturn err\n}\nc\n"


def lines_of(text):
    return text.splitlines(keepends=True)


def insert_above(n, k=2):
    def f(text):
        ls = lines_of(text)
        return "".join(ls[:n - 1] + [f"new{i}\n" for i in range(k)] + ls[n - 1:])
    return f


def replace_line(n, new):
    def f(text):
        ls = lines_of(text)
        ls[n - 1] = new + "\n"
        return "".join(ls)
    return f


def delete_lines(a, b):
    def f(text):
        ls = lines_of(text)
        return "".join(ls[:a - 1] + ls[b:])
    return f


def reindent(text):
    return text.replace("line10\n", "line10   \n")


# Each case: name, initial files, anchor (path, lines, side), how the code
# changes (where: commit | worktree | rename-commit), expected (state, path, lines).
CASES = [
    ("unchanged", BASE, (10, 12), "commit", None, ("current", "f.txt", [10, 12])),
    ("line inserted above", BASE, (10, 12), "commit", insert_above(3, 2), ("moved", "f.txt", [12, 14])),
    ("lines deleted above", BASE, (10, 12), "commit", delete_lines(2, 4), ("moved", "f.txt", [7, 9])),
    ("edit below only", BASE, (10, 12), "commit", replace_line(18, "x"), ("current", "f.txt", [10, 12])),
    ("trailing whitespace only", BASE, (10, 12), "commit", reindent, ("current", "f.txt", [10, 12])),
    ("edit in place", BASE, (10, 12), "commit", replace_line(11, "LINE11 edited"), ("changed", "f.txt", [10, 12])),
    ("edit in place grows", BASE, (10, 10), "commit",
     lambda t: t.replace("line10\n", "line10a\nline10b\n"), ("changed", "f.txt", [10, 11])),
    ("edit in place plus insert above", BASE, (10, 12), "commit",
     lambda t: insert_above(2, 3)(replace_line(11, "zz")(t)), ("changed", "f.txt", [13, 15])),
    ("delete", BASE, (10, 12), "commit", delete_lines(10, 12), ("outdated", "f.txt", None)),
    ("delete with context", BASE, (10, 12), "commit", delete_lines(6, 16), ("outdated", "f.txt", None)),
    ("file deleted", BASE, (10, 12), "commit", lambda t: None, ("outdated", "f.txt", None)),
    ("duplicate block, insert above", DUP, (6, 8), "commit",
     # 4 lines above put the FIRST copy at the old 6-8: same-place would pick the wrong one.
     lambda t: "q\nq\nq\nq\n" + t, ("moved", "f.txt", [10, 12])),
    ("duplicate block, first copy edited", DUP, (6, 8), "commit",
     lambda t: t.replace("a\nif err != nil {\n\treturn err\n", "a\nif err != nil {\n\treturn wrap(err)\n"),
     ("current", "f.txt", [6, 8])),
    ("duplicate block with same context, second edited plus insert above", DUP2, (12, 12), "commit",
     # Regression: the overlap fallback used the unshifted line and picked block 1 (28).
     lambda t: insert_above(1, 23)(replace_line(12, "value: 2")(t)), ("changed", "f.txt", [35, 35])),
    ("rename", BASE, (10, 12), "rename", None, ("current", "g.txt", [10, 12])),
    ("rename and insert above", BASE, (10, 12), "rename", insert_above(1, 1), ("moved", "g.txt", [11, 13])),
    ("worktree-only edit", BASE, (10, 12), "worktree", insert_above(5, 1), ("moved", "f.txt", [11, 13])),
    ("worktree-only edit in place", BASE, (10, 12), "worktree", replace_line(12, "w"), ("changed", "f.txt", [10, 12])),
    ("anchor at file start, edited", BASE, (1, 2), "commit", replace_line(1, "first"), ("changed", "f.txt", [1, 2])),
    ("anchor at file end, edited", BASE, (19, 20), "commit", replace_line(20, "last"), ("changed", "f.txt", [19, 20])),
]


class ResolveTable(unittest.TestCase):
    def test_cases(self):
        for name, text, lines, where, change, (state, path, exp) in CASES:
            with self.subTest(name):
                anchor.clear_cache()
                wt = make_repo({"f.txt": text, "other.txt": "o\n"})
                a = anchor.capture(wt, "f.txt", list(lines))
                self.assertFalse(a["dirty"])
                self.assertEqual(a["snippet"], text.splitlines()[lines[0] - 1:lines[1]])
                cur_path = "f.txt"
                if where == "rename":
                    git(wt, "mv", "f.txt", "g.txt")
                    cur_path = "g.txt"
                new = change(text) if change else text
                if where == "worktree":
                    write(wt, cur_path, new)
                    target = gitx.snapshot(wt)
                else:
                    commit(wt, {cur_path: new} if new is not None else {cur_path: None})
                    target = gitx.head(wt)
                r = anchor.resolve(wt, a, target)
                self.assertEqual((r["state"], r["path"], r["lines"]), (state, path, exp), r)


class ResolveSpecial(unittest.TestCase):
    def test_untracked_file(self):
        wt = make_repo({"f.txt": BASE})
        write(wt, "new.go", "package x\n\nfunc A() {}\nfunc B() {}\n")
        a = anchor.capture(wt, "new.go", [3, 3])
        self.assertTrue(a["dirty"])
        self.assertEqual(a["snippet"], ["func A() {}"])
        self.assertNotEqual(a["src"], a["commit"])
        r = anchor.resolve(wt, a, "worktree")
        self.assertEqual((r["state"], r["lines"]), ("current", [3, 3]))
        write(wt, "new.go", "package x\n\nimport \"os\"\n\nfunc A() {}\nfunc B() {}\n")
        r = anchor.resolve(wt, a, "worktree")
        self.assertEqual((r["state"], r["lines"]), ("moved", [5, 5]))
        # Committed later: still found against the commit.
        commit(wt, {})
        r = anchor.resolve(wt, a, gitx.head(wt))
        self.assertEqual((r["state"], r["lines"]), ("moved", [5, 5]))
        root = gitx.merge_base(wt, "no-such-base")  # unknown base: the root commit
        self.assertIn("+++ b/new.go", gitx.diff(wt, root, "worktree"))

    def test_dirty_capture_then_commit(self):
        wt = make_repo({"f.txt": BASE})
        write(wt, "f.txt", insert_above(1, 4)(BASE).replace("line10\n", "line10 edited\n"))
        a = anchor.capture(wt, "f.txt", [14, 15])  # line10 (edited), line11 in the dirty file
        self.assertTrue(a["dirty"])
        self.assertEqual(a["snippet"], ["line10 edited", "line11"])
        commit(wt, {})
        r = anchor.resolve(wt, a, gitx.head(wt))
        self.assertEqual((r["state"], r["lines"]), ("current", [14, 15]))

    def test_dirty_file_clean_range(self):
        # Only lines an uncommitted change touches are dirty: committed
        # lines in an edited file are captured from HEAD, in its numbering.
        wt = make_repo({"f.txt": BASE})
        head = gitx.head(wt)
        write(wt, "f.txt", insert_above(1, 4)(BASE).replace("line18\n", "line18 edited\n"))
        a = anchor.capture(wt, "f.txt", [14, 15])  # line10, line11, both committed
        self.assertEqual((a["dirty"], a["src"], a["lines"]), (False, head, [10, 11]))
        self.assertEqual(a["snippet"], ["line10", "line11"])
        r = anchor.resolve(wt, a, "worktree")
        self.assertEqual((r["state"], r["lines"]), ("moved", [14, 15]))
        b = anchor.capture(wt, "f.txt", [21, 22])  # line17 and the edited line18
        self.assertTrue(b["dirty"])
        self.assertEqual(b["lines"], [21, 22])
        c = anchor.capture(wt, "f.txt", [2, 3])  # inserted lines
        self.assertTrue(c["dirty"])

    def test_old_side(self):
        wt = make_repo({"f.txt": BASE})
        git(wt, "branch", "develop")
        git(wt, "checkout", "-q", "-b", "feat")
        commit(wt, {"f.txt": delete_lines(10, 11)(BASE)})
        mb = gitx.merge_base(wt, "develop")
        a = anchor.capture(wt, "f.txt", [10, 11], side="old", base=mb)
        self.assertEqual(a["side"], "old")
        self.assertEqual(a["snippet"], ["line10", "line11"])
        self.assertEqual(a["src"], mb)
        commit(wt, {"f.txt": "top\n" + delete_lines(10, 11)(BASE)})  # branch moves on
        r = anchor.resolve(wt, a, gitx.merge_base(wt, "develop"))
        self.assertEqual((r["state"], r["side"], r["lines"]), ("current", "old", [10, 11]))
        # Base gains a line above, gets merged in: the merge-base moves.
        git(wt, "checkout", "-q", "develop")
        commit(wt, {"f.txt": "header\n" + BASE})
        git(wt, "checkout", "-q", "feat")
        git(wt, "merge", "-q", "--no-edit", "-X", "theirs", "develop")
        r = anchor.resolve(wt, a, gitx.merge_base(wt, "develop"))
        self.assertEqual((r["state"], r["lines"]), ("moved", [11, 12]))

    def test_old_side_via_env_base(self):
        wt = make_repo({"f.txt": BASE})
        git(wt, "branch", "develop")
        commit(wt, {"f.txt": delete_lines(1, 1)(BASE)})
        os.environ["DECK_BASE"] = "develop"
        try:
            a = anchor.capture(wt, "f.txt", [1, 1], side="old")
        finally:
            del os.environ["DECK_BASE"]
        self.assertEqual(a["snippet"], ["line1"])

    def test_cache_and_stats(self):
        wt = make_repo({"f.txt": BASE})
        a = anchor.capture(wt, "f.txt", [5, 6])
        anchor.clear_cache()
        before = anchor.STATS["current"]
        r1 = anchor.resolve(wt, a, gitx.head(wt))
        r2 = anchor.resolve(wt, a, gitx.head(wt))
        self.assertEqual(r1, r2)
        self.assertEqual(anchor.STATS["current"], before + 1)  # second call was cached

    def test_binary_file_anchors_whole_file_without_snippet(self):
        png = "\x89PNG\r\n\x1a\n\0\0\0\rIHDR\n" + "x\n" * 5
        wt = make_repo({"logo.png": png})
        a = anchor.capture(wt, "logo.png", [3, 4])
        self.assertEqual((a["lines"], a["binary"], a["snippet"], a["before"], a["after"]),
                         ([1, 1], True, [], [], []))
        r = anchor.resolve(wt, a, "worktree")
        self.assertEqual((r["state"], r["lines"], r["binary"]), ("current", [1, 1], True))
        commit(wt, {"logo.png": png + "y\n"})
        r = anchor.resolve(wt, a, gitx.head(wt))
        self.assertEqual((r["state"], r["lines"], r["binary"]), ("changed", [1, 1], True))
        # a thread written before deck knew binaries: raw bytes as its snippet
        legacy = dict(a, binary=None, snippet=png.splitlines()[:1])
        r = anchor.resolve(wt, legacy, gitx.head(wt))
        self.assertEqual((r["state"], r["binary"]), ("changed", True))

    def test_capture_errors(self):
        wt = make_repo({"f.txt": "a\nb\n"})
        with self.assertRaises(ValueError):
            anchor.capture(wt, "f.txt", [2, 5])
        with self.assertRaises(ValueError):
            anchor.capture(wt, "nope.txt", [1, 1])


class SuggestResolvingCommit(unittest.TestCase):
    def test_suggest(self):
        wt = make_repo({"f.txt": BASE})
        a = anchor.capture(wt, "f.txt", [10, 12])
        commit(wt, {"f.txt": insert_above(1, 2)(BASE)}, "unrelated above")
        self.assertIsNone(anchor.suggest_resolving_commit(wt, a))
        t = insert_above(1, 2)(BASE)
        fix = commit(wt, {"f.txt": replace_line(13, "fixed")(t)}, "the fix")
        commit(wt, {"f.txt": replace_line(13, "again")(t)}, "later")
        self.assertEqual(anchor.suggest_resolving_commit(wt, a), fix[:len(
            git(wt, "rev-parse", "--short", fix).strip())])

    def test_no_suggestion_once_the_commit_left_history(self):
        # Regression: after a rebase onto main, the walk ran <old commit>..HEAD,
        # met main's own commit first (no f.txt there) and named it as the
        # commit that resolved the thread.
        wt = make_repo({"base.txt": "b\n"})
        git(wt, "checkout", "-q", "-b", "feat")
        commit(wt, {"f.txt": BASE}, "add f")
        a = anchor.capture(wt, "f.txt", [10, 12])
        git(wt, "checkout", "-q", "main")
        commit(wt, {"other.txt": "o\n"}, "main moves on")
        git(wt, "checkout", "-q", "feat")
        git(wt, "rebase", "-q", "main")
        write(wt, "f.txt", replace_line(11, "wip")(BASE))
        self.assertIsNone(anchor.suggest_resolving_commit(wt, a))

    def test_suggest_worktree(self):
        wt = make_repo({"f.txt": BASE})
        a = anchor.capture(wt, "f.txt", [10, 12])
        write(wt, "f.txt", replace_line(11, "wip")(BASE))
        self.assertEqual(anchor.suggest_resolving_commit(wt, a), "worktree")
        self.assertIsNone(anchor.suggest_resolving_commit(wt, a, include_worktree=False))


if __name__ == "__main__":
    unittest.main()
