"""Derive local references without following paths or executing embedded HTML."""
import json
import re
from urllib.parse import unquote


# The reader supports inline links, backslash escapes and backtick spans.
# Scan each line once, keeping fenced examples out of the index.
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_TOKEN = re.compile(r"\\[!-~]|`+|\[|\]\(")


def _prose(text):
    """The lines outside fenced code."""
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
        yield line


_SPAN = re.compile(r"(`+)(?!`).*?(?<!`)\1(?!`)")


def _html(text):
    """The lines that may hold a page's own HTML, code taken out."""
    return [_SPAN.sub("", line) for line in _prose(text) if "<" in line or "=" in line]


def has_html(text):
    """Whether a Markdown page may mix in HTML. The page decides (md.js)."""
    return any(re.search(r"<[a-z]", line, re.I) for line in _html(text))


def _markdown(text):
    for line in _prose(text):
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


PARTS = ("diagram", "map", "source", "trace")
_PART = re.compile(r"""<deck-(%s)\b[^>]*>\s*<script type=["']application/json["'][^>]*>(.*?)</script>""" % "|".join(PARTS), re.S | re.I)


def parts(text):
    """(kind, JSON) of each diagram, map, source or trace inside a Markdown page."""
    return [(m[1].lower(), m[2]) for m in _PART.finditer("\n".join(_prose(text)))]


def stray_part(text):
    """A <deck-diagram> or the like without its data, or None."""
    rest = "\n".join(_html(_PART.sub("", "\n".join(_prose(text)))))
    found = re.search(r"<deck-(%s)\b" % "|".join(PARTS), rest, re.I)
    return found and found[1].lower()


def _data(text, kind):
    tag = f'<script type="application/json" id="{kind}">'
    return text.partition(tag)[2].partition("</script>")[0]


def _hrefs(payload, kind):
    """The links in a diagram's or map's data."""
    if kind not in ("diagram", "map") or not payload:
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


MEDIA_TYPES = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
               "webp": "image/webp", "webm": "video/webm", "mp4": "video/mp4"}
_MEDIA = re.compile(r"[^./\\\x00-\x1f\x7f][^/\\\x00-\x1f\x7f]*\.(\w+)")


def media_type(name):
    """The type of a picture or recording Deck can show, or None. SVG is
    left out: opened on its own it can run scripts."""
    found = isinstance(name, str) and len(name) <= 255 and _MEDIA.fullmatch(name)
    return MEDIA_TYPES.get(found[1].lower()) if found else None


_HREF = re.compile(r"""<a\s[^>]*?href\s*=\s*["']([^"']+)""", re.I)
_EMBEDDED = re.compile(r"""(?:src|before|after|poster)\s*=\s*["']((?:\./)?media/[^"'/\\]+)""", re.I)


def media(text, html=False):
    """The files in media/ that a page shows or links to, in order."""
    names = {}
    for url in _EMBEDDED.findall(text) if html else [*_markdown(text), *_EMBEDDED.findall("\n".join(_html(text)))]:
        path = unquote(url.removeprefix("./"))
        if path.startswith("media/"):
            names[path[len("media/"):]] = None
    return list(names)


def targets(text, kind):
    if kind == "md":
        links = [*_markdown(text), *_HREF.findall("\n".join(_html(text))),
                 *(url for part, data in parts(text) for url in _hrefs(data, part))]
    elif kind in ("diagram", "map"):
        links = _hrefs(_data(text, kind), kind)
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
