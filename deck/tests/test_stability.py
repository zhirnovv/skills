"""Things that once left Deck stuck, wrong or swollen in real use."""
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

from deck import anchor, cli, gitx, pin, server, store
from deck.tests.test_gitx import commit, git, make_repo, write


def files_in(wt, tree):
    return set(git(wt, "ls-tree", "-r", "--name-only", tree).split())


class GitTimeoutTest(unittest.TestCase):
    def test_stuck_filter_is_killed_and_the_worktree_recovers(self):
        wt = make_repo({"a.txt": "a"})
        mark = "31.4159"
        git(wt, "config", "filter.stuck.clean", f"sleep {mark}")
        write(wt, ".gitattributes", "*.big filter=stuck\n")
        write(wt, "x.big", "data")
        with mock.patch.dict(os.environ, {"DECK_GIT_TIMEOUT": "1"}):
            started, errors = time.monotonic(), []

            def ask():
                try:
                    gitx.snapshot(wt)
                except gitx.GitError as e:
                    errors.append(str(e))
            threads = [threading.Thread(target=ask) for _ in range(3)]
            for t in threads:
                t.start()
            for t in threads:
                t.join(15)
            self.assertLess(time.monotonic() - started, 10)
            self.assertEqual(len(errors), 3)
            self.assertIn("no answer after 1 s", errors[0])
            left = subprocess.run(["pgrep", "-f", f"sleep {mark}"], capture_output=True, text=True).stdout
            self.assertEqual(left, "")
            os.unlink(os.path.join(wt, "x.big"))
            self.assertIn("a.txt", files_in(wt, gitx.snapshot(wt)))
        self.assertFalse(gitx._live)

    def test_slow_worktree_list_does_not_hold_up_others(self):
        wt = make_repo({"a": "a"})
        app = server.App(repo=wt)
        app.worktrees()
        gate, real = threading.Event(), gitx.list_worktrees

        def slow(repo):
            gate.wait(5)
            return real(repo)
        with mock.patch.object(gitx, "list_worktrees", slow):
            t = threading.Thread(target=lambda: app.worktrees(fresh=True))
            t.start()
            time.sleep(0.1)
            started = time.monotonic()
            self.assertEqual(len(app.worktrees()), 1)
            self.assertLess(time.monotonic() - started, 1)
            gate.set()
            t.join()


class SnapshotTest(unittest.TestCase):
    def test_paths_git_cannot_add_are_left_out(self):
        wt = make_repo({"a.txt": "a\n", "gone.txt": "x\n"})
        subprocess.run(["git", "init", "-q", os.path.join(wt, "empty")], check=True)
        write(wt, "a.txt", "edited\n")
        write(wt, "new.txt", "new\n")
        os.unlink(os.path.join(wt, "gone.txt"))
        tree = gitx.snapshot(wt)
        self.assertEqual(files_in(wt, tree), {"a.txt", "new.txt"})
        self.assertEqual(gitx.show_file(wt, tree, "a.txt"), "edited\n")

    def test_files_that_come_and_go(self):
        wt = make_repo({"a.txt": "a"})
        stop = threading.Event()

        def churn(k):
            i = 0
            while not stop.is_set():
                Path(wt, f"t{k}-{i % 40}").write_text("x" * 200)
                Path(wt, f"t{k}-{(i + 20) % 40}").unlink(missing_ok=True)
                i += 1
                time.sleep(0.0002)
        threads = [threading.Thread(target=churn, args=(k,)) for k in range(2)]
        for t in threads:
            t.start()
        try:
            for _ in range(25):
                self.assertIn("a.txt", files_in(wt, gitx.snapshot(wt)))
        finally:
            stop.set()
            for t in threads:
                t.join()

    def test_a_call_made_during_a_snapshot_sees_its_own_edit(self):
        wt = make_repo({"a.txt": "a"})
        real, running, gate = gitx._snapshot, threading.Event(), threading.Event()

        def slow(path):
            tree = real(path)
            running.set()
            gate.wait(5)
            return tree
        with mock.patch.object(gitx, "_snapshot", slow):
            first = threading.Thread(target=lambda: gitx.snapshot(wt))
            first.start()
            running.wait(5)
            write(wt, "late.txt", "after it started")
            out = []
            second = threading.Thread(target=lambda: out.append(gitx.snapshot(wt)))
            second.start()
            time.sleep(0.1)
            gate.set()
            first.join()
            second.join()
        self.assertIn("late.txt", files_in(wt, out[0]))
        self.assertFalse(gitx._SNAP)


class BigFileTest(unittest.TestCase):
    def test_never_enters_the_patch(self):
        wt = make_repo({"a.txt": "a\n"})
        write(wt, "a.txt", "b\n")
        write(wt, "data.csv", "1,2,3,4\n" * 300_000)
        real, sizes = gitx.run, []

        def spy(w, args, **kw):
            out = real(w, args, **kw)
            if "diff" in args and "--numstat" not in args:
                sizes.append(len(out))
            return out
        with mock.patch.object(gitx, "run", spy):
            d = server.build_diff(wt, git(wt, "rev-parse", "HEAD").strip(), gitx.snapshot(wt))
        by = {f["path"]: f for f in d["files"]}
        self.assertTrue(by["data.csv"]["large"] and by["data.csv"]["hash"] and by["data.csv"]["pid"])
        self.assertEqual(by["data.csv"]["additions"], 300_000)
        self.assertIn("+b", d["patch"])
        self.assertLess(max(sizes), 10_000)
        with mock.patch.object(server, "MAX_SHOWN", 1000), self.assertRaises(server.ApiError) as e:
            server.build_diff(wt, git(wt, "rev-parse", "HEAD").strip(), gitx.snapshot(wt), "data.csv")
        self.assertEqual(e.exception.code, 413)


class ResolvingCommitTest(unittest.TestCase):
    def test_long_history_is_not_walked_and_renames_are_followed(self):
        base = "".join(f"line {i}\n" for i in range(1, 31))
        wt = make_repo({"f.txt": base})
        a = anchor.capture(wt, "f.txt", [10, 12])
        for i in range(30):
            commit(wt, {"other.txt": str(i)}, f"other {i}")
        git(wt, "mv", "f.txt", "g.txt")
        git(wt, "commit", "-qm", "rename")
        fix = commit(wt, {"g.txt": base.replace("line 11\n", "fixed\n")}, "fix")
        commit(wt, {"other.txt": "z"}, "later")
        real, calls = gitx.run, []

        def spy(w, args, **kw):
            calls.append(args[0])
            return real(w, args, **kw)
        with mock.patch.object(gitx, "run", spy):
            self.assertTrue(fix.startswith(anchor.suggest_resolving_commit(wt, a)))
            self.assertLess(len(calls), 25)
            calls.clear()
            self.assertTrue(fix.startswith(anchor.suggest_resolving_commit(wt, a)))
            self.assertLess(len(calls), 6)


class DiscardLockTest(unittest.TestCase):
    def test_snapshot_is_taken_before_the_lock(self):
        wt = make_repo({"f.txt": "1\n2\n3\n4\n5\n"})
        st = store.Store(wt)
        th = st.apply({"op": "create", "anchor": anchor.capture(wt, "f.txt", [3, 3]), "body": "x"}, "user")
        write(wt, "f.txt", "1\n2\n5\n")
        real, held = gitx.snapshot, []

        def spy(w):
            held.append(store._held.__dict__.get("depth", {}).get(st.lock_path, 0))
            return real(w)
        with mock.patch.object(gitx, "snapshot", spy):
            cli._resolve(st, {"op": "resolve", "thread": th["id"], "kind": "discarded"}, "user")
        self.assertEqual(st.get(th["id"])["status"], "resolved")
        self.assertEqual(set(held), {0})
        self.assertNotEqual(pin.live_targets(wt)["new"], None)


class OpenTest(unittest.TestCase):
    """Real servers, from a copy of the code that can be 'updated'."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        root = Path(self.tmp.name)
        here = Path(__file__).parents[2]
        for part in ("bin", "deck", "deck-ui"):
            subprocess.run(["cp", "-r", str(here / part), str(root / part)], check=True)
        self.root, self.wt = root, make_repo({"a": "a"})
        import socket
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            self.port = s.getsockname()[1]
        self.env = dict(os.environ, DECK_STATE_DIR=str(root / "state"), DECK_ARCHIVE_DIR=str(root / "archive"))
        self.addCleanup(self.run_deck, "stop")

    def run_deck(self, *args):
        return subprocess.run([str(self.root / "bin/deck"), *args], cwd=self.wt, env=self.env,
                              capture_output=True, text=True)

    def open(self):
        import json
        out = self.run_deck("open", "--json", "--port", str(self.port), "--host", "127.0.0.1")
        self.assertEqual(out.returncode, 0, out.stderr)
        return json.loads(out.stdout)

    def test_two_at_once_then_an_update(self):
        got = []
        threads = [threading.Thread(target=lambda: got.append(self.open())) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len({d["pid"] for d in got}), 1)
        self.assertEqual(sum(d["started"] for d in got), 1)
        with open(self.root / "deck" / "fmt_new.py", "w") as f:
            f.write("# a new version\n")
        after = self.open()
        self.assertTrue(after["started"])
        self.assertNotEqual(after["pid"], got[0]["pid"])
        self.assertEqual(after["port"], self.port)
        self.assertFalse(self.open()["started"])


if __name__ == "__main__":
    sys.exit(unittest.main())
