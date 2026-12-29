"""Worktree artifacts, and the pictures and recordings they show (media/). The CLI creates files. Deck can answer questions and archive or restore files."""
import base64
import contextlib
import html
import os
import re
import secrets
import stat
import zipfile
from collections import OrderedDict
from threading import Lock
from contextlib import ExitStack, contextmanager

from deck import gitx, legacy, offline, store
from deck.artifact_links import has_html, media, media_type, targets
from deck.context import prepare
from deck.templates import LABELS, scripts


MAX_SIZE = 4 * 1024 * 1024
MAX_MEDIA = 32 * 1024 * 1024
PREFIX = "project/materials/"
COMMIT = re.compile(r"^<!--\s*(?:deck|vr)-commit:\s*([a-f0-9]{7,64})\s*-->\s*")
CATEGORY = re.compile(r"^<!--\s*deck-kind:\s*([a-z-]+)\s*-->\s*")
ANSWERED = "<!-- deck-answered -->"
ANSWER_HEADING = "\n<!-- deck-answer -->\n## Answer\n"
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


@contextmanager
def _archive(fd, create=False):
    if create:
        try:
            os.mkdir(".archive", 0o700, dir_fd=fd)
        except FileExistsError:
            pass
    archive = os.open(".archive", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
    try:
        yield archive
    finally:
        os.close(archive)


@contextmanager
def _media(fd, create=False):
    if create:
        with contextlib.suppress(FileExistsError):
            os.mkdir("media", 0o700, dir_fd=fd)
    folder = os.open("media", os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
    try:
        yield folder
    finally:
        os.close(folder)


def _media_bytes(folder, name):
    """The whole file, or None for anything Deck doesn't show."""
    if not media_type(name):
        return None
    try:
        handle = os.open(name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=folder)
    except OSError:
        return None
    with os.fdopen(handle, "rb") as f:
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > MAX_MEDIA:
            return None
        return f.read()


def media_file(wt, name):
    """(type, bytes) of one file in project/materials/media/."""
    data = None
    if media_type(name) and _ignored(wt, ["media/" + name]):
        with contextlib.suppress(OSError), _directory(wt) as fd, _media(fd) as folder:
            data = _media_bytes(folder, name)
    if data is None:
        raise FileNotFoundError(f"media/{name} isn't in this worktree")
    return media_type(name), data


def add_media(wt, paths):
    """Copy pictures and recordings into media/. Never replaces a different file."""
    files = {}
    for path in paths:
        name = os.path.basename(path)
        if not media_type(name):
            raise store.StoreError(f"{name}: expected a png, jpg, gif, webp, webm or mp4 file")
        if os.path.getsize(path) > MAX_MEDIA:
            raise store.StoreError(f"{name} is over {MAX_MEDIA >> 20} MiB. Record less, or at a smaller size")
        with open(path, "rb") as f:
            data = f.read()
        if files.setdefault(name, data) != data:
            raise store.StoreError(f"Two different files are called {name}")
    prepare(wt)
    with store.flock(legacy.lock_path(gitx.git_common_dir(wt))), _directory(wt) as fd, _media(fd, create=True) as folder:
        if _ignored(wt, ["media/" + n for n in files]) != {"media/" + n for n in files}:
            raise store.StoreError("project/materials/media/ must be ignored and untracked")
        new = [n for n in files if not _stat(folder, n)]
        for name in files:
            if name not in new and _media_bytes(folder, name) != files[name]:
                raise store.StoreError(f"media/{name} already exists and differs. Choose another name")
        for name in new:
            _write_local(folder, name, files[name], None)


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


def _contents(fd, name, full, *, original=False, strict=False):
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
            if original:
                return raw
            text = raw.decode("utf-8-sig", "strict" if strict else "replace")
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
    label = LABELS.get(category[1]) if category else None
    if label:
        text = text[category.end():]
    kind = name.rsplit(".", 1)[1].lower()
    question = kind == "md" and category and category[1] == "question"
    if question:
        answered = text.startswith(ANSWERED)
        if answered:
            text = text[len(ANSWERED):].lstrip("\r\n").replace(ANSWER_HEADING, "\n## Answer\n", 1)
    match = TITLE.search(text) if kind == "html" else re.search(r"^# +(.+)$", text, re.M)
    title = html.unescape(match[1]) if match else name.rsplit(".", 1)[0].replace("-", " ")
    entry = dict(name=name, kind=kind, title=" ".join(title.split())[:160] or name,
                 revision=str(info.st_mtime_ns), modified=int(info.st_mtime * 1000), commit=ref[1] if ref else None)
    if label:
        entry.update(category=category[1], label=label)
    if question:
        entry["status"] = "answered" if answered else "open"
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
                        if (entry["kind"] == "html" or has_html(entry["text"])) and (shown := _embedded(fd, name, entry["text"])):
                            entry["media"] = shown
                        if parts := scripts(entry["kind"], entry["text"]):
                            entry["scripts"] = parts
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
    items.sort(key=lambda a: (order.get(a["name"], len(order)), -a["modified"], a["name"]))
    for step, item in enumerate(items, 1):
        if item["name"] in order:
            item["step"] = step
    return items


def _write_local(fd, name, payload, info):
    """Publish a fully written file, checking for concurrent edits first."""
    tmp = ".deck-" + secrets.token_hex(12)
    handle = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
    try:
        with os.fdopen(handle, "wb") as out:
            out.write(payload)
        if info is None:
            os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
        else:
            now = os.stat(name, dir_fd=fd, follow_symlinks=False)
            if not os.path.samestat(info, now) or now.st_ctime_ns != info.st_ctime_ns:
                raise store.StateError(f"{name} changed. Reload before saving.")
            os.replace(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
    finally:
        try:
            os.unlink(tmp, dir_fd=fd)
        except FileNotFoundError:
            pass


def reorder(wt, names, *, before=None, after=None, remove=False):
    """Move a block without losing unrelated entries or archived slots."""
    moving = set(names)
    anchor = before if before is not None else after
    if not names or len(moving) != len(names) or anchor in moving:
        raise store.StoreError("Choose distinct filenames and a separate anchor")
    with store.flock(legacy.lock_path(gitx.git_common_dir(wt))):
        active = {item["name"] for item in artifacts(wt)}
        for name in names + ([anchor] if anchor is not None else []):
            if name not in active or name.splitlines() != [name]:
                raise store.StoreError(f"Expected an active artifact filename: {name!r}")
        try:
            with _directory(wt) as fd:
                if not _ignored(wt, [".order"]):
                    raise store.StoreError(".order must be ignored and untracked")
                try:
                    result = _contents(fd, ".order", True, strict=True)
                    if not result:
                        raise store.StoreError("Expected a regular .order text file up to 4 MiB")
                    text, info, _ = result
                except FileNotFoundError:
                    text, info = "", None
                lines = [n for n in text.splitlines() if n not in moving]
                if not remove:
                    index = 0
                    if anchor is not None:
                        if anchor not in lines:
                            lines.append(anchor)
                        index = lines.index(anchor) + (after is not None)
                    lines[index:index] = names
                payload = "".join(n + "\n" for n in lines).encode()
                if len(payload) > MAX_SIZE:
                    raise store.StoreError("Reading order exceeds 4 MiB")
                if payload != text.encode():
                    _write_local(fd, ".order", payload, info)
        except (OSError, UnicodeError) as e:
            raise store.StoreError("Cannot safely update project/materials/.order") from e


def set_answer(wt, name, revision, answer):
    """Record a decision in a question's Markdown. Null reopens it."""
    if not isinstance(name, str) or not _valid(name) or not name.lower().endswith(".md"):
        raise store.StoreError("Expected a local Markdown question")
    if answer is not None and (not isinstance(answer, str) or not answer.strip()
                               or "\0" in answer or "<!-- deck-answer" in answer):
        raise store.StoreError("Enter an answer")
    try:
        with store.flock(legacy.lock_path(gitx.git_common_dir(wt))), _directory(wt) as fd:
            if not _ignored(wt, [name]):
                raise store.StoreError("Question must be ignored and untracked")
            result = _contents(fd, name, True, strict=True)
            if not result or str(result[1].st_mtime_ns) != revision:
                raise store.StateError("Question changed. Reload before saving.")
            text, info, _ = result
            ref = COMMIT.match(text)
            offset = ref.end() if ref else 0
            header = CATEGORY.match(text[offset:])
            if not header or header[1] != "question":
                raise store.StoreError("Expected a Question artifact")
            prefix, body = text[:offset + header.end()], text[offset + header.end():]
            if body.startswith(ANSWERED) != (answer is None):
                raise store.StateError("Question is already in that state")
            if answer is None:
                body = body[len(ANSWERED):].lstrip("\r\n")
                before, sep, after = body.rpartition(ANSWER_HEADING)
                if sep:
                    body = before + "\n## Previous answer\n" + after
            else:
                body = f"{ANSWERED}\n{body}\n{ANSWER_HEADING}\n{answer.strip()}\n"
            payload = (prefix + body).encode()
            if len(payload) > MAX_SIZE:
                raise store.StoreError("Question and answer exceed 4 MiB")
            _write_local(fd, name, payload, info)
    except OSError as e:
        raise store.StoreError("Cannot update the local question") from e


def archived(wt):
    """Archive metadata is only requested when the user opens Archived."""
    items = []
    try:
        with _directory(wt) as fd, _archive(fd) as archive:
            names = [n for n in os.listdir(archive) if _valid(n)]
            allowed = _ignored(wt, [".archive/" + n for n in names])
            for name in names:
                if ".archive/" + name not in allowed:
                    continue
                try:
                    item = _read(archive, name, True)
                except OSError:
                    continue
                if item:
                    del item["text"]
                    items.append(item)
    except FileNotFoundError:
        pass
    except OSError as e:
        raise store.StoreError("Cannot read the artifact archive") from e
    return sorted(items, key=lambda item: (-item["modified"], item["name"]))


def move_artifact(wt, name, revision, restore):
    """Move an ignored file without replacing an existing destination."""
    if not isinstance(name, str) or not _valid(name) or not isinstance(revision, str):
        raise store.StoreError("Expected a local artifact name and revision")
    lock = legacy.lock_path(gitx.git_common_dir(wt))
    try:
        with store.flock(lock), _directory(wt) as fd:
            paths = {name, ".archive/" + name}
            if _ignored(wt, paths) != paths:
                raise store.StoreError("Both artifact paths must be ignored and untracked")
            with _archive(fd, create=not restore) as archive:
                src, dst = (archive, fd) if restore else (fd, archive)
                result = _contents(src, name, True)
                if not result or str(result[1].st_mtime_ns) != revision:
                    raise store.StateError("Artifact changed or unavailable. Refresh and try again.")
                # Unlike rename, link fails atomically if the target exists.
                os.link(name, name, src_dir_fd=src, dst_dir_fd=dst, follow_symlinks=False)
                try:
                    os.unlink(name, dir_fd=src)
                except OSError:
                    os.unlink(name, dir_fd=dst)
                    raise
    except FileExistsError:
        raise store.StateError(f"{name} already exists in the destination. Neither file was changed.") from None
    except FileNotFoundError:
        raise store.StateError("Artifact unavailable. Refresh and try again.") from None
    except OSError as e:
        raise store.StoreError("Cannot move this artifact. Check the local archive directory.") from e


def _shown(fd, name, text):
    """The media a page shows that are really there: {name: bytes}."""
    found = {}
    with contextlib.suppress(OSError), _media(fd) as folder:
        for shown in media(text, name.lower().endswith(".html")):
            if (data := _media_bytes(folder, shown)) is not None:
                found[shown] = data
    return found


def _embedded(fd, name, text):
    """The same as data: addresses, for a page that can't ask Deck for files."""
    return {n: f"data:{media_type(n)};base64," + base64.b64encode(d).decode() for n, d in _shown(fd, name, text).items()}


def _export_file(fd, name, files, guide=None):
    try:
        if files:
            doc = _read(fd, name, True)
            if doc:
                if guide:
                    doc["guide"] = guide
                if shown := _embedded(fd, name, doc["text"]):
                    doc["media"] = shown
                return offline.page(doc, files)
            data = None
        else:
            data = _contents(fd, name, True, original=True)
    except OSError:
        data = None
    if data is None:
        raise FileNotFoundError("Artifact unavailable")
    return data


def export(wt, out, name=None, *, styled=False):
    """Write a single file or flat ZIP in reading order and return its download name."""
    if name is not None and not _valid(name):
        raise store.StoreError("Expected a local .md or .html filename")
    listing = [] if name else artifacts(wt)
    names = [name] if name else [item["name"] for item in listing]
    guide = [item["name"] for item in listing if "step" in item]
    if not names:
        raise FileNotFoundError("No artifacts to export")
    files = offline.filenames(names) if styled else {}
    if styled and len(guide) > 1:
        # Record only adjacent pages. The filename map handles collisions.
        steps = {n: dict(step=i+1, total=len(guide), prev=guide[i-1] if i else None,
                         next=guide[i+1] if i+1 < len(guide) else None)
                 for i, n in enumerate(guide)}
    else:
        steps = {}
    try:
        with _directory(wt) as fd:
            # Recheck visibility before reading. Never silently send a partial ZIP.
            if _ignored(wt, names) != set(names):
                raise FileNotFoundError
            if name:
                out.write(_export_file(fd, name, files))
                return files.get(name, name)
            else:
                with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
                    extra = {}
                    for entry in names:
                        data = _export_file(fd, entry, files, steps.get(entry))
                        archive.writestr(files.get(entry, entry), data)
                        if not styled:
                            extra.update(_shown(fd, entry, data.decode("utf-8", "replace")))
                    for entry, data in extra.items():
                        archive.writestr("media/" + entry, data)
                return "deck-artifacts.zip"
    except FileNotFoundError:
        raise FileNotFoundError("Artifact unavailable. Refresh Deck and retry.") from None


def check_media(wt, text, html=False):
    for shown in media(text, html):
        try:
            media_file(wt, shown)
        except FileNotFoundError as e:
            raise store.StoreError(f"{e}. Add it with --media FILE") from None


def save(wt, name, document):
    """Create one ignored, private file. Refuse collisions, including links."""
    if not _valid(name):
        raise store.StoreError("Expected a local .md or .html filename")
    payload = document.encode("utf-8")
    if b"\0" in payload or len(payload) > MAX_SIZE:
        raise store.StoreError("Expected text up to 4 MiB")
    check_media(wt, document, name.lower().endswith(".html"))
    prepare(wt)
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


# --- moving between worktrees -------------------------------------------------

def _put(fd, name, raw, mtime_ns, info=None):
    _write_local(fd, name, raw, info)
    os.utime(name, ns=(mtime_ns, mtime_ns), dir_fd=fd, follow_symlinks=False)


def _stat(fd, name):
    try:
        return os.stat(name, dir_fd=fd, follow_symlinks=False)
    except FileNotFoundError:
        return None


def _names(fd, extra=()):
    return [n for n in os.listdir(fd) if _valid(n) or n in extra]


def _raw(fd, name):
    """(bytes, mtime_ns), or None for anything Deck would not list."""
    try:
        info = _stat(fd, name)
        raw = _contents(fd, name, True, original=True)
    except OSError:
        return None
    return None if info is None or raw is None else (raw, info.st_mtime_ns)


def _load(fd, wt):
    names = _ignored(wt, _names(fd, (".order",)))
    active = {n: r for n in sorted(names) if (r := _raw(fd, n))}
    shelved = set()
    with contextlib.suppress(FileNotFoundError), _archive(fd) as archive:
        shelved = set(_names(archive))
    return active, shelved


def _carry_media(wt, source, fd, result):
    with contextlib.suppress(FileNotFoundError), _directory(source) as there, _media(there) as old:
        names = sorted(n for n in os.listdir(old) if media_type(n))
        allowed = _ignored(wt, ["media/" + n for n in names])
        if not names:
            return
        with _media(fd, create=True) as new:
            for name in names:
                data, label = _media_bytes(old, name), "media/" + name
                if data is None:
                    continue
                if _stat(new, name):
                    result["same" if _media_bytes(new, name) == data else "differs"].append(label)
                elif label not in allowed:
                    result["differs"].append(label)
                else:
                    _write_local(new, name, data, None)
                    result["copied"].append(label)


def carry(wt, source):
    """Bring source's active artifacts into wt. Never overwrites a file and
    never brings back one that wt archived. Returns what needs a decision."""
    common = os.path.realpath(gitx.git_common_dir(wt))
    source = os.path.realpath(source)
    if source == os.path.realpath(wt):
        raise store.StoreError("Choose another worktree to carry artifacts from")
    if not os.path.isdir(source):
        raise store.StoreError(f"{source} doesn't exist. A removed worktree takes its artifacts with it")
    if os.path.realpath(gitx.git_common_dir(source)) != common or os.path.realpath(gitx.toplevel(source)) != source:
        raise store.StoreError(f"{source} is not a worktree of this repo")
    try:
        with _directory(source) as fd:
            active, shelved = _load(fd, source)
    except FileNotFoundError:
        raise store.StoreError(f"No artifacts found for {source}") from None
    except OSError as e:
        raise store.StoreError(f"Cannot read artifacts of {source}") from e
    order = active.pop(".order", None)
    prepare(wt)
    result = {"from": os.path.join(source, "project", "materials"), "copied": [], "same": [], "differs": [], "archivedHere": [], "archivedThere": []}
    try:
        with store.flock(legacy.lock_path(common)), _directory(wt) as fd:
            mine, put_away = _load(fd, wt)
            mine_order = mine.pop(".order", None)
            allowed = _ignored(wt, list(active) + [".order"])
            for name, (raw, mtime) in active.items():
                if name in mine:
                    result["same" if mine[name][0] == raw else "differs"].append(name)
                elif name in put_away:
                    result["archivedHere"].append(name)
                elif name not in allowed or _stat(fd, name):
                    result["differs"].append(name)
                else:
                    _put(fd, name, raw, mtime)
                    result["copied"].append(name)
            _carry_media(wt, source, fd, result)
            result["archivedThere"] = sorted(n for n in shelved - set(active) if n in mine)
            if order and ".order" in allowed:
                steps = order[0].decode("utf-8", "replace").splitlines()
                have = mine_order[0].decode("utf-8", "replace").splitlines() if mine_order else []
                merged = have + [n for n in steps if n in result["copied"] and n not in have]
                if merged != have:
                    _write_local(fd, ".order", "".join(n + "\n" for n in merged).encode(), _stat(fd, ".order"))
    except OSError as e:
        raise store.StoreError("Cannot write artifacts to this worktree") from e
    return result
