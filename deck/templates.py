"""The starters behind `deck artifact KIND`: an example to adapt, in starters/.

A diagram, map, source or trace is an element (deck-ui/components/). It can sit
in any page, or be a page of its own, which then carries the element's code."""
import html
import json
import re
from pathlib import Path
from typing import NamedTuple

from deck.artifact_links import PARTS, has_html, media, parts, stray_part
from deck.store import StoreError


class Template(NamedTuple):
    label: str
    file: str  # in starters/
    block: str = ""  # A page made from JSON keeps it in a script with this id.

    @property
    def extension(self):
        return ".html" if self.block else ".md"

    def source(self):
        return (Path(__file__).parent / "starters" / self.file).read_text(encoding="utf-8")

    def example(self):
        if not self.block:
            return self.source()
        data = json.loads(self.source())
        data.pop("commit", None)
        return {"title": self.label, **data}


KINDS = {
    "diagram": Template("Architecture", "diagram.json", "diagram"),
    "map": Template("Module map", "map.json", "map"),
    "source": Template("Annotated source", "source.json", "unit"),
    "trace": Template("Execution trace", "trace.json", "trace"),
    "md": Template("Markdown", "page.md"),
    "proof": Template("Proof", "proof.md"),
    "question": Template("Question", "question.md"),
    "rationale": Template("Rationale", "rationale.md"),
}
# No longer offered. Pages saved as one keep their name.
LABELS = {**{k: t.label for k, t in KINDS.items()}, "comparison": "Comparison", "contract": "Contract"}


UI = Path(__file__).resolve().parents[1] / "deck-ui"
PAGE = """<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>:root {{ color-scheme: light dark }} body {{ margin: 0; background: light-dark(#fff, #22272e) }}</style>
<!-- Edit the JSON below. Write "<\\/" for any "</" inside strings. -->
<deck-{kind} page>
<script type="application/json" id="{block}">
{data}
</script>
</deck-{kind}>
<script>
{scripts}</script>
</html>
"""


def scripts(kind, text):
    """The code of Deck's elements that a page's own HTML needs, or ""."""
    if "<deck-" not in text.lower() and not (kind == "md" and has_html(text)):
        return ""
    used = [k for k in PARTS if f"<deck-{k}" in text.lower()]
    return "".join((UI / name).read_text(encoding="utf-8") for name in ["components.js", *(f"components/{k}.js" for k in used)])


def _require(condition, message):
    if not condition:
        raise StoreError(message)


def _rows(value, field):
    _require(isinstance(value, list) and all(isinstance(r, dict) for r in value),
             f"Expected an array of objects for {field}")
    return value


def _text(obj, key):
    value = obj.get(key)
    _require(isinstance(value, str) and value.strip(), f"Expected text for {key}")
    return value


def _diagram(view):
    """Each level is local. Relationships never silently cross a scope."""
    _text(view, "title")
    columns = view.get("columns")
    _require(isinstance(columns, list) and columns, "Provide diagram columns")
    ids = set()
    for column in columns:
        _require(_rows(column, "column"), "Diagram columns cannot be empty")
        for node in column:
            key = _text(node, "id")
            _require(key not in ids, f"Duplicate diagram node {key}")
            ids.add(key)
            if "inside" in node:
                _require(isinstance(node["inside"], dict), "Expected a nested diagram for inside")
                _diagram(node["inside"])
    for link in _rows(view.get("links", []), "links"):
        a, b = _text(link, "from"), _text(link, "to")
        _require(a in ids and b in ids and a != b, f"Invalid diagram relationship {a} → {b}")
        _text(link, "label")


def _validate(kind, obj):
    _require(isinstance(obj, dict), "Expected a JSON object")
    if kind == "diagram":
        return _diagram(obj)
    _text(obj, "title")
    if kind == "map":
        _text(obj, "module")
        parts = _rows(obj.get("parts"), "parts")
        nodes = parts + _rows(obj.get("callers", []), "callers") + _rows(obj.get("uses", []), "uses")
        ids = {_text(n, "id") for n in nodes}
        _require(parts and len(ids) == len(nodes), "Include parts and use unique node IDs")
        for part in parts:
            _text(part, "file")
            if "code" in part:
                _text(part, "code")
                start = part.get("start", 1)
                _require(type(start) is int and 0 < start < 2**53, "Expected a positive start line")
            _rows(part.get("symbols", []), "symbols")
            _require(isinstance(part.get("marks", []), list), "Expected an array of marks")
        summary = obj.get("summary", {})
        _require(isinstance(summary, dict) and isinstance(summary.get("next", []), list),
                 "Expected a summary object with optional next array")
        for edge in _rows(obj.get("edges", []), "edges"):
            _require(_text(edge, "from") in ids and _text(edge, "to") in ids, "Unknown map endpoint")
    elif kind == "source":
        _text(obj, "file")
        code = _text(obj, "code")
        start = obj.get("start", 1)
        end = start + len(code.splitlines()) if type(start) is int else 0
        _require(type(start) is int and start > 0 and end < 2**53, "Expected a positive start line")
        for field in ("callers", "out", "assumptions", "why"):
            _rows(obj.get(field, []), field)
        for field in ("flags", "edges", "open"):
            _require(isinstance(obj.get(field, []), list), f"Expected an array for {field}")
        for step in _rows(obj.get("steps", []), "steps"):
            a, b = step.get("from"), step.get("to")
            _require(type(a) is int and type(b) is int and start <= a <= b < end,
                     "Step lies outside the source listing")
    elif kind == "trace":
        cases = _rows(obj.get("cases"), "cases")
        _require(cases, "Provide at least one trace case")
        for case in cases:
            _text(case, "label")
            _text(case, "outcome")
            steps = _rows(case.get("steps"), "steps")
            _require(steps, "Each case needs a step")
            for step in steps:
                _text(step, "name")
                _text(step, "detail")


def check_parts(text):
    """Refuse a diagram, map, source or trace that couldn't be drawn."""
    for part, data in parts(text):
        try:
            data = json.loads(data)
        except ValueError as e:
            raise StoreError(f'<deck-{part}>: {e}. Write "<\\/" for any "</" inside strings') from e
        _validate(part, {"title": part, **data} if isinstance(data, dict) else data)
    stray = stray_part(text)
    _require(not stray, f'<deck-{stray}> needs its data in <script type="application/json">. See deck artifact {stray}')


def render(kind, content, sha=None):
    """Produce an ordinary file, independent of Deck once written."""
    template = KINDS[kind]
    prefix = f"<!-- deck-commit: {sha} -->\n" if sha else ""
    if kind != "md":
        prefix += f"<!-- deck-kind: {kind} -->\n"
    if not template.block:
        _require(isinstance(content, str) and content.strip(), "Expected a Markdown document on stdin")
        _require(kind != "proof" or media(content) or re.search(r"^\s*(```|~~~|\|.*\d)", content, re.M),
                 "A proof shows what happened: a picture, a recording, output in a code block or measurements in a table")
        check_parts(content)
        return prefix + content
    _validate(kind, content)
    data = dict(content)
    title = html.escape(data["title"])
    if sha:
        data["commit"] = sha[:7]
    else:
        data.pop("commit", None)
    # Prevent source strings containing closing script tags from ending the data block.
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, indent=1).replace("<", r"\u003c")
    return prefix + PAGE.format(title=title, kind=kind, block=template.block, data=payload, scripts=scripts("html", f"<deck-{kind}"))
