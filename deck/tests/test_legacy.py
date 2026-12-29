import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from deck import gitx, legacy, store, viewed
from deck.tests.test_gitx import commit, git, make_repo

ROOT = Path(__file__).parents[2]


class LegacyTest(unittest.TestCase):
    def setUp(self):
        self.wt = make_repo({"a": "1"})
        self.common = Path(self.wt, ".git")

    def note(self, ref, text, sha="HEAD", verb="add"):
        git(self.wt, "notes", "--ref=" + ref, verb, "-m", text, sha)

    def shown(self, sha="HEAD"):
        return git(self.wt, "log", "-1", "--no-notes", "--notes=deck", "--format=%N", sha)

    def test_moves_data_once_and_old_paths_still_reach_it(self):
        (self.common / "vr").mkdir()
        (self.common / "vr/viewed.jsonl").write_text("{}\n")
        (self.common / "vr.lock").touch()
        inode = (self.common / "vr.lock").stat().st_ino
        self.assertEqual(Path(viewed.log_path(str(self.common))).read_text(), "{}\n")
        self.assertEqual(os.stat(viewed.lock_path(str(self.common))).st_ino, inode)
        self.assertTrue((self.common / "vr").is_symlink())
        (self.common / "vr/viewed.jsonl").write_text("old copy wrote this")
        self.assertIn("old copy", Path(viewed.log_path(str(self.common))).read_text())
        self.assertEqual((self.common / "vr.lock").stat().st_ino, inode)

    def test_lock_file_keeps_one_inode_and_folder_links_are_followed(self):
        old, new = self.common / "vr.lock", self.common / "deck.lock"
        old.touch()
        self.assertEqual(legacy.lock_path(str(self.common)), str(new))
        self.assertFalse(old.is_symlink() or new.is_symlink())
        self.assertEqual(old.stat().st_ino, new.stat().st_ino)
        with tempfile.TemporaryDirectory() as home:
            real = Path(home, "dotfiles")
            real.mkdir()
            (real / "kept").touch()
            Path(home, "vr").symlink_to(real)
            found = legacy.adopt(home + "/vr", home + "/deck")
            self.assertEqual(os.listdir(found), ["kept"])

    def test_notes_merge_without_a_git_identity(self):
        self.note("vr", "old reason")
        commit(self.wt, {"a": "2"}, "two")
        self.note("deck", "new reason")
        for key in ("user.name", "user.email"):
            subprocess.run(["git", "config", "--unset", key], cwd=self.wt)
        git(self.wt, "config", "user.useConfigOnly", "true")
        clean = {k: v for k, v in os.environ.items() if not k.startswith(("GIT_AUTHOR", "GIT_COMMITTER"))}
        with mock.patch.dict(os.environ, dict(clean, GIT_CONFIG_GLOBAL=os.devnull), clear=True):
            legacy.notes(self.wt)
        self.assertIn("old reason", self.shown("HEAD~1"))
        self.assertIn("new reason", self.shown())

    def test_never_replaces_new_data(self):
        for name in ("vr", "deck"):
            (self.common / name).mkdir()
            (self.common / name / "viewed.jsonl").write_text(name)
        self.assertEqual(Path(viewed.log_path(str(self.common))).read_text(), "deck")
        self.assertEqual((self.common / "vr/viewed.jsonl").read_text(), "vr")

    def test_user_folders_move(self):
        with tempfile.TemporaryDirectory() as home, mock.patch.dict(os.environ, {"HOME": home}):
            os.environ.pop("DECK_ARCHIVE_DIR", None)
            old = Path(home, ".local/share/vr/archive")
            old.mkdir(parents=True)
            (old / "x").touch()
            self.assertEqual(os.listdir(store.archive_root()), ["x"])
            self.assertEqual(os.listdir(old), ["x"])
            self.assertIn("/share/deck/", store.archive_root())

    def test_notes_are_copied_then_merged(self):
        first = commit(self.wt, {"a": "2"}, "one")
        self.note("vr", "first reason")
        self.assertEqual(gitx.graph(self.wt, None)[0][0]["note"].strip(), "first reason")
        commit(self.wt, {"a": "3"}, "two")
        self.note("deck", "new reason")
        self.note("vr", "written by an old copy")
        self.note("vr", "more", first, "append")
        legacy.notes(self.wt)
        self.assertIn("new reason", self.shown())
        self.assertIn("written by an old copy", self.shown())
        self.assertIn("more", self.shown(first))
        self.assertEqual(self.shown(first).count("first reason"), 1)
        before = git(self.wt, "rev-parse", "refs/notes/deck")
        legacy.notes(self.wt)
        self.assertEqual(git(self.wt, "rev-parse", "refs/notes/deck"), before)

    def test_old_command_settings_and_headers(self):
        env = {"VR_PORT": "1", "VR_BASE": "x", "DECK_BASE": "y"}
        legacy.environment(env)
        self.assertEqual((env["DECK_PORT"], env["DECK_BASE"]), ("1", "y"))
        out = subprocess.run([str(ROOT / "bin/vr"), "--help"], capture_output=True, text=True, check=True).stdout
        self.assertIn("usage: deck", out)
        from deck.artifacts import artifacts
        from deck.context import prepare
        prepare(self.wt)
        Path(self.wt, "project/materials/a.md").write_text("<!-- vr-commit: abcdef0 -->\n# A")
        self.assertEqual(artifacts(self.wt)[0]["commit"], "abcdef0")
