"""The branch's context: project/context.json in the worktree, shown by Deck
as the branch overview. Its rules live here, so whoever writes it is told what
to fix instead of having to know them. Git owns the commit notes."""
import json
import os
import re
from pathlib import Path

from deck import gitx, legacy, store

NAME = "project/context.json"
OLD = "project/CONTEXT.md"  # free text, before 0.34; read until it is replaced
MAX_SIZE = 64 * 1024

EXAMPLE = {
    "title": "What the branch is, in a few words",
    "summary": "What it does and why, in one or two plain sentences for someone who hasn't seen the code.",
    "attention": [
        {"title": "What could go wrong", "text": "What to check, or what happens if nobody does.", "code": "src/queue.js#retry"},
        {"title": "A choice that is yours", "text": "What it is about. The page has the options.", "page": "open-questions.md"},
    ],
    "added": [
        {"title": "Message queue", "text": "Shows three at a time. The rest wait.", "code": "src/queue.js#createQueue",
         "proof": "queue-proof.md",
         "uses": [{"title": "Timer", "text": "Removes a message after five seconds.", "code": "src/timer.js#start"}]},
    ],
    "next": ["The next step."],
    "keep": ["What must stay true, and why."],
}
# What a branch starts with: every field, nothing in it. Deck shows placeholders.
EMPTY = {k: "" if isinstance(v, str) else [] for k, v in EXAMPLE.items()}
# Longest text and most items of each field.
TEXT = {"title": 50, "summary": 200, "text": 90, "next": 80, "keep": 120, "code": 400, "page": 255, "proof": 255}
MOST = {"attention": 3, "added": 4, "uses": 3, "next": 2, "keep": 3}
WORDS = 120  # all that shows before anything is unfolded: one screen
DEPTH = 3
ITEM = {"attention": ("title", "text", "code", "page"), "added": ("title", "text", "code", "proof", "uses")}


def rules():
    return (f"It must fit one screen: {WORDS} words in all, at most {MOST['attention']} attention, "
            f"{MOST['added']} added and {MOST['next']} next. "
            f"Say each thing once, in everyday words, within these characters: "
            + ", ".join(f"{k} {n}" for k, n in TEXT.items() if k not in ("code", "page", "proof")) + ". "
            f"keep, at most {MOST['keep']}, is for the next agent and doesn't show on the page. "
            "Only title and summary are required. "
            "code is a path from the repo root, then #name of what to show. Not a line number. "
            "An attention item can have page instead: a file in project/materials/ that says more. "
            "An added item can have proof: a page there that shows it works. "
            "When unsure whether something belongs, leave it out.")


def _path(wt, name):
    path = Path(wt) / name
    if path.parent.is_symlink() or path.is_symlink() or (path.exists() and not path.is_file()):
        raise store.StoreError(f"{name} must be a local file")
    return path


def code_problem(wt, code):
    """Why a code link leads nowhere in wt, or None."""
    path, _, name = code.partition("#")
    if not path or path.startswith("/") or ".." in path.split("/") or re.match(r"[a-zA-Z][\w+.-]*:", path):
        return "write a path from the repo root, such as src/queue.js#createQueue"
    if re.fullmatch(r"L?\d+(-L?\d+)?", name):
        return "name the function or value instead of a line, which moves"
    if wt is None:
        return None
    full = os.path.join(wt, path)
    if not os.path.isfile(full):
        return f"{path} doesn't exist"
    if name:
        with open(full, encoding="utf-8", errors="replace") as f:
            if not re.search(r"(?<![\w$-])" + re.escape(name) + r"(?![\w$-])", f.read()):
                return f"{name} isn't in {path}"
    return None


def page_problem(wt, page):
    """Why a page link leads nowhere in wt, or None."""
    if not re.fullmatch(r"[^./\\][^/\\]*\.(md|html)", page, re.I):
        return "write the name of a file in project/materials/, such as open-questions.md"
    if wt is None or os.path.isfile(os.path.join(wt, "project/materials", page)):
        return None
    return f"{page} isn't in project/materials/"


def _words(data):
    """The words on screen before anything is unfolded."""
    shown = [data.get("title", ""), data.get("summary", ""), *data.get("next", [])]
    for item in [*data.get("attention", []), *data.get("added", [])]:
        shown += [item.get("title", ""), item.get("text", "")]
    return sum(len(s.split()) for s in shown)


def check(data, wt=None):
    """What breaks the rules, as a list of sentences. ValueError when data
    can't be shown at all. wt: also follow the code links there."""
    problems = []

    def text(value, field, where):
        if not isinstance(value, str):
            raise ValueError(f"{where} must be text")
        if not value.strip():
            problems.append(f"{where} is empty. Leave it out or fill it in")
        if len(value) > TEXT[field]:
            problems.append(f"{where} has {len(value)} characters. Cut it to {TEXT[field]}")
        if field not in ("code", "page", "proof") and re.search(r"\]\(|https?://", value):
            problems.append(f"{where} holds a link. Use code or page for links")

    def known(obj, fields, where):
        if not isinstance(obj, dict):
            raise ValueError(f"{where} must be an object")
        for key in obj:
            if key not in fields:
                problems.append(f"{where} has an unknown field {key!r}. Use {', '.join(fields)}")

    def many(value, field, where):
        if not isinstance(value, list):
            raise ValueError(f"{where} must be a list")
        if len(value) > MOST[field]:
            problems.append(f"{where} has {len(value)} items. Keep the {MOST[field]} that matter most")

    def items(value, field, fields, where, depth=1):
        many(value, field, where)
        for i, item in enumerate(value):
            at = f"{where}[{i}]"
            known(item, fields, at)
            for key in ("title", "text"):
                if key in item:
                    text(item[key], key, f"{at}.{key}")
                else:
                    problems.append(f"{at} needs a {key}")
            if "code" in item:
                text(item["code"], "code", f"{at}.code")
                if why := code_problem(wt, item["code"]):
                    problems.append(f"{at}.code: {why}")
            elif "uses" in fields:
                problems.append(f"{at} needs a code link")
            if "page" in item and "page" in fields:
                text(item["page"], "page", f"{at}.page")
                if "code" in item:
                    problems.append(f"{at} has code and page. Keep one, and let the page link to the code")
                if why := page_problem(wt, item["page"]):
                    problems.append(f"{at}.page: {why}")
            if "proof" in item and "proof" in fields:
                text(item["proof"], "proof", f"{at}.proof")
                if why := page_problem(wt, item["proof"]):
                    problems.append(f"{at}.proof: {why}")
            if "uses" in item:
                if depth >= DEPTH:
                    problems.append(f"{at}.uses goes too deep. Stop at {DEPTH} levels")
                items(item["uses"], "uses", fields, f"{at}.uses", depth + 1)

    known(data, tuple(EXAMPLE), "context")
    for key in ("title", "summary"):
        if key in data:
            text(data[key], key, key)
        else:
            problems.append(f"context needs a {key}")
    for key, fields in ITEM.items():
        if key in data:
            items(data[key], key, fields, key)
    for key in ("next", "keep"):
        if key in data:
            many(data[key], key, key)
            for i, line in enumerate(data[key]):
                text(line, key, f"{key}[{i}]")
    if (n := _words(data)) > WORDS:
        problems.append(f"The overview has {n} words. Cut it to {WORDS}: drop the least important items first")
    return problems


def prepare(wt):
    """The folders, ignored in this repo only. Creates no context."""
    folder = Path(wt) / "project"
    materials = folder / "materials"
    if folder.is_symlink():
        raise store.StoreError("project must be a local directory")
    if materials.is_symlink() or (materials.exists() and not materials.is_dir()):
        raise store.StoreError("project/materials must be a local directory")
    # Never hide an unrelated project/ subtree or add a config commit.
    for name in (NAME, OLD):
        _path(wt, name)
        if gitx.run(wt, ["ls-files", "--", name]):
            raise store.StoreError(f"{name} is tracked. Keep private context out of tracked files.")
    common = Path(gitx.git_common_dir(wt))
    with store.flock(legacy.lock_path(str(common))):
        store.ignore_local(wt, NAME, OLD, "project/materials/")
        folder.mkdir(exist_ok=True)
        materials.mkdir(mode=0o700, exist_ok=True)


def start(wt):
    """Give a worktree without a context an empty one. An older free text
    that says something stays the context."""
    path, old = _path(wt, NAME), _path(wt, OLD)
    if path.exists() or (old.exists() and old.read_text(encoding="utf-8", errors="replace").strip()):
        return False
    prepare(wt)
    store.atomic_write(str(path), json.dumps(EMPTY, indent=2) + "\n")
    return True


def read(wt):
    """{overview, text, problem, updated}: the context, else the old free
    text; problem says why a context.json can't be shown. An empty one counts as
    none."""
    out = {"overview": None, "text": "", "problem": None, "updated": None}
    path = _path(wt, NAME)
    if path.exists():
        out["updated"] = path.stat().st_mtime
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            check(data)
            if not any(data.values()):
                return {**out, "updated": None}
            out["overview"] = data
        except (ValueError, RecursionError) as e:
            out["problem"] = f"{NAME} can't be read: {e}"
        return out
    old = _path(wt, OLD)
    if old.exists():
        out["text"] = old.read_text(encoding="utf-8", errors="replace")
        out["updated"] = old.stat().st_mtime if out["text"] else None
    return out


def merge(wt, raw):
    """The saved context with raw's fields in place of its own; null drops one."""
    new = json.loads(raw)
    if not isinstance(new, dict):
        raise ValueError("Pass an object with the fields to change")
    data = {**(read(wt)["overview"] or {}), **new}
    return json.dumps({k: data[k] for k in [*EXAMPLE, *data] if data.get(k) is not None})


def save(wt, raw):
    """Write raw (JSON) as the context, or raise ValueError with every
    rule it breaks."""
    if len(raw) > MAX_SIZE:
        raise ValueError("The context is too long")
    try:
        data = json.loads(raw)
    except RecursionError as e:
        raise ValueError("The context is nested too deep") from e
    if problems := check(data, wt):
        raise ValueError("Not saved. Fix these:\n" + "\n".join("- " + p for p in problems))
    prepare(wt)
    store.atomic_write(str(_path(wt, NAME)), json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    return data
