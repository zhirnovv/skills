"""Read-only worktree artifacts. No registry and no raw HTML routes."""
import html
import os
import re
import stat
from contextlib import ExitStack, contextmanager

from vr import gitx, store


MAX_SIZE = 4 * 1024 * 1024
PREFIX = "project/materials/"
COMMIT = re.compile(r"^<!--\s*vr-commit:\s*([a-f0-9]{7,64})\s*-->\s*")
TITLE = re.compile(r"<title>([^<]{1,240})</title>", re.I)


def _valid(name):
    return (name and not name.startswith(".") and name.lower().endswith((".md", ".html"))
            and not re.search(r"[/\\\x00-\x1f\x7f\ud800-\udfff]", name))


@contextmanager
def _directory(wt):
    # Hold the directory open across listing and reading. Neither path
    # component nor the final file may redirect us to a different tree.
    with ExitStack() as stack:
        fd = None
        for component in (wt, "project", "materials"):
            fd = os.open(component, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            stack.callback(os.close, fd)
        yield fd


def _ignored(wt, names):
    if not names:
        return set()
    paths = b"".join((PREFIX + n).encode() + b"\0" for n in names)
    # check-ignore omits tracked files, including files added with git add -f.
    found = gitx.run(wt, ["check-ignore", "-z", "--stdin"], input=paths, check=False)
    return {p[len(PREFIX):] for p in found.split("\0") if p.startswith(PREFIX)}


def _read(fd, name, full):
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW
    with ExitStack() as stack:
        handle = os.open(name, flags, dir_fd=fd)
        stack.callback(os.close, handle)
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_SIZE:
            return None
        with os.fdopen(handle, "rb", closefd=False) as f:
            raw = f.read(MAX_SIZE + 1 if full else 4096)
    if len(raw) > MAX_SIZE or b"\0" in raw:
        return None
    text = raw.decode("utf-8-sig", "replace")
    ref = COMMIT.match(text)
    if ref:
        text = text[ref.end():]
    kind = name.rsplit(".", 1)[1].lower()
    match = TITLE.search(text) if kind == "html" else re.search(r"^# +(.+)$", text, re.M)
    title = html.unescape(match[1]) if match else name.rsplit(".", 1)[0].replace("-", " ")
    entry = dict(name=name, kind=kind, title=" ".join(title.split())[:160] or name,
                 modified=int(info.st_mtime * 1000), commit=ref[1] if ref else None)
    if full:
        entry["text"] = text
    return entry


def artifacts(wt, name=None):
    """List metadata newest first, or return one named document with its body."""
    if name is not None and not _valid(name):
        raise store.StoreError("Expected a local .md or .html filename")
    items = []
    try:
        with _directory(wt) as fd:
            names = [name] if name else [n for n in os.listdir(fd) if _valid(n)]
            for n in _ignored(wt, names):
                try:
                    entry = _read(fd, n, name is not None)
                except OSError:
                    continue  # removed, unreadable, or a symlink
                if entry:
                    if name:
                        return entry
                    items.append(entry)
    except FileNotFoundError:
        pass
    except OSError as e:
        raise store.StoreError("Cannot read local project/materials/") from e
    if name:
        raise FileNotFoundError("Artifact unavailable. Use an ignored local .md or .html file up to 4 MiB.")
    return sorted(items, key=lambda a: (-a["modified"], a["name"]))
