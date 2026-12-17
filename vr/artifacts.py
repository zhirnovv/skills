"""Worktree artifacts. Only the local CLI writes files. HTTP reads JSON."""
import html
import os
import re
import stat
from collections import OrderedDict
from threading import Lock
from contextlib import ExitStack, contextmanager

from vr import gitx, store
from vr.artifact_links import targets
from vr.context import context
from vr.templates import KINDS


MAX_SIZE = 4 * 1024 * 1024
PREFIX = "project/materials/"
COMMIT = re.compile(r"^<!--\s*vr-commit:\s*([a-f0-9]{7,64})\s*-->\s*")
CATEGORY = re.compile(r"^<!--\s*deck-kind:\s*([a-z-]+)\s*-->\s*")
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


# Listing runs on every Inbox refresh. Cache just filenames by file identity,
# never the document body or whether another file is visible to a worktree.
_references = OrderedDict()
_ref_lock = Lock()


def _links(file, info, head, kind):
    if kind not in ("md", "map", "diagram"):
        return ()
    key = (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns, info.st_size, kind)
    with _ref_lock:
        if key in _references:
            _references.move_to_end(key)
            return _references[key]
    raw = head + file.read(MAX_SIZE + 1 - len(head))
    links = targets(raw.decode("utf-8-sig", "replace"), kind) if len(raw) <= MAX_SIZE and b"\0" not in raw else ()
    with _ref_lock:
        _references[key] = links
        if len(_references) > 512:
            _references.popitem(last=False)
    return links


def _contents(fd, name, full):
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
            links = ()
            if not full:
                category = CATEGORY.match(COMMIT.sub("", text, count=1))
                kind = "md" if name.lower().endswith(".md") else category and category[1]
                links = _links(f, info, raw, kind)
            return text, info, links


def _read(fd, name, full):
    result = _contents(fd, name, full)
    if not result:
        return None
    text, info, links = result
    ref = COMMIT.match(text)
    if ref:
        text = text[ref.end():]
    category = CATEGORY.match(text)
    template = KINDS.get(category[1]) if category else None
    if template:
        text = text[category.end():]
    kind = name.rsplit(".", 1)[1].lower()
    match = TITLE.search(text) if kind == "html" else re.search(r"^# +(.+)$", text, re.M)
    title = html.unescape(match[1]) if match else name.rsplit(".", 1)[0].replace("-", " ")
    entry = dict(name=name, kind=kind, title=" ".join(title.split())[:160] or name,
                 revision=str(info.st_mtime_ns), modified=int(info.st_mtime * 1000), commit=ref[1] if ref else None)
    if template:
        entry.update(category=category[1], label=template.label)
    if links:
        entry["links"] = links
    if full:
        entry["text"] = text
    return entry


def artifacts(wt, name=None):
    """Read a document, or list the reading sequence followed by recent additions."""
    if name is not None and not _valid(name):
        raise store.StoreError("Expected a local .md or .html filename")
    items = []
    order = {}
    try:
        with _directory(wt) as fd:
            names = [name] if name else [n for n in os.listdir(fd) if _valid(n) or n == ".order"]
            for n in _ignored(wt, names):
                try:
                    if n == ".order":
                        # Use these names only for sorting already-discovered files.
                        result = _contents(fd, n, True)
                        if result:
                            for line in result[0].splitlines():
                                order.setdefault(line, len(order))
                        continue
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
    available = {item["name"] for item in items}
    for item in items:
        links = [n for n in item.pop("links", ()) if n in available and n != item["name"]]
        if links:
            item["links"] = links
    return sorted(items, key=lambda a: (order.get(a["name"], len(order)), -a["modified"], a["name"]))


def save(wt, name, document):
    """Create one ignored, private file. Refuse collisions, including links."""
    if not _valid(name):
        raise store.StoreError("Expected a local .md or .html filename")
    payload = document.encode("utf-8")
    if b"\0" in payload or len(payload) > MAX_SIZE:
        raise store.StoreError("Expected text up to 4 MiB")
    context(wt, init=True)
    with _directory(wt) as fd:
        if name not in _ignored(wt, [name]):
            raise store.StoreError("Artifact destination is tracked or not ignored")
        try:
            handle = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=fd)
        except FileExistsError:
            raise store.StoreError(f"{name} already exists. Choose a new filename.") from None
        try:
            with os.fdopen(handle, "wb") as out:
                out.write(payload)
        except OSError:
            os.unlink(name, dir_fd=fd)
            raise
