"""One worktree-local document. Git owns the commit notes."""
from pathlib import Path

from vr import gitx, store


def context(wt, init=False):
    folder = Path(wt) / "project"
    path = folder / "CONTEXT.md"
    if folder.is_symlink() or path.is_symlink() or (path.exists() and not path.is_file()):
        raise store.StoreError("project/CONTEXT.md must be a local file")
    if init:
        # Never hide an unrelated project/ subtree or add a config commit.
        if gitx.run(wt, ["ls-files", "--", "project/CONTEXT.md"]):
            raise store.StoreError("project/CONTEXT.md is tracked. Keep private context out of tracked files.")
        common = Path(gitx.git_common_dir(wt))
        with store.flock(str(common / "vr.lock")):
            store.ignore_local(wt, "project/CONTEXT.md", "project/materials/")
            folder.mkdir(exist_ok=True)
            if not path.exists():
                path.touch(mode=0o600, exist_ok=False)
    if not path.exists():
        return ""
    with path.open(encoding="utf-8", errors="replace") as f:
        return f.read()
