"""Derive local references without following paths or executing embedded HTML."""
import json
import re
from urllib.parse import unquote


# The reader supports inline links, backslash escapes and backtick spans.
# Scan each line once, keeping fenced examples out of the index.
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_TOKEN = re.compile(r"\\[!-~]|`+|\[|\]\(")


def _markdown(text):
    fence = None
    for line in text.splitlines():
        if fence:
            stripped = line.strip()
            if len(stripped) >= len(fence) and not stripped.strip(fence[0]):
                fence = None
            continue
        start = _FENCE.match(line)
        if start and "`" not in line[start.end():]:
            fence = start[1]
            continue
        if "](" not in line:
            continue
        opened = None
        skip = 0
        for match in _TOKEN.finditer(line):
            if match.start() < skip:
                continue
            token = match[0]
            if token.startswith("`"):
                end = line.find(token, match.end())
                if end != -1:
                    skip = end + len(token)
            elif token == "[":
                opened = match.end()
            elif token == "](" and opened is not None:
                if match.start() > opened:
                    depth = 0
                    for j in range(match.end(), len(line)):
                        ch = line[j]
                        if ch.isspace() or ch in "<>":
                            break
                        if ch == "(":
                            depth += 1
                        elif ch == ")":
                            if not depth:
                                yield line[match.end():j]
                                skip = j + 1
                                break
                            depth -= 1
                        skip = j + 1
                opened = None


def _diagram(text, kind):
    tag = f'<script type="application/json" id="{kind}">'
    payload = text.partition(tag)[2].partition("</script>")[0]
    if not payload:
        return
    try:
        pending = [json.loads(payload)]
    except (ValueError, RecursionError):
        return
    while pending:
        view = pending.pop()
        if not isinstance(view, dict):
            continue
        groups = [view.get(k) for k in ("callers", "parts", "uses")] if kind == "map" else [view.get("links")]
        if kind == "diagram" and isinstance(view.get("columns"), list):
            groups.extend(view["columns"])
        for group in groups:
            if not isinstance(group, list):
                continue
            for obj in group:
                if isinstance(obj, dict):
                    if isinstance(obj.get("href"), str):
                        yield obj["href"]
                    if kind == "diagram" and "inside" in obj:
                        pending.append(obj["inside"])


def targets(text, kind):
    if kind == "md":
        links = _markdown(text)
    elif kind in ("diagram", "map"):
        links = _diagram(text, kind)
    else:
        return ()
    names = {}
    for url in links:
        try:
            name = unquote(url.removeprefix("./"), errors="strict")
        except UnicodeDecodeError:
            continue
        if (name.lower().endswith((".md", ".html")) and len(name) <= 255
                and not name.startswith(".") and not re.search(r"[/\\:\x00-\x1f\x7f]", name)
                and "?" not in url and "#" not in url):
            names[name] = None
    return tuple(names)
