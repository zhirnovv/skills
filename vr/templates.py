"""Deck starters. The editable examples live alongside their skills."""
import html
import json
from pathlib import Path
from typing import NamedTuple

from vr.store import StoreError


class Template(NamedTuple):
    label: str
    skill: str
    block: str = ""  # HTML templates embed example JSON in a script with this id.
    filename: str = "artifact"

    @property
    def extension(self):
        return ".html" if self.block else ".md"

    def source(self):
        path = Path(__file__).resolve().parents[1] / "skills" / self.skill
        return (path / (self.filename + self.extension)).read_text(encoding="utf-8")

    def split(self):
        tag = f'<script type="application/json" id="{self.block}">'
        before, rest = self.source().split(tag, 1)
        example, after = rest.split("</script>", 1)
        return before + tag, example, "</script>" + after

    def example(self):
        if not self.skill:
            return "# A short title\n\nWrite freely here.\n"
        if not self.block:
            return self.source()
        _, example, _ = self.split()
        data = json.loads(example)
        data.pop("commit", None)
        return {"title": self.label, **data}


KINDS = {
    "diagram": Template("Architecture", "overview", "diagram", "diagram"),
    "map": Template("Module map", "overview", "map"),
    "source": Template("Annotated source", "narrow-down", "unit"),
    "trace": Template("Execution trace", "trace", "trace"),
    "md": Template("Markdown", ""),
    "comparison": Template("Comparison", "research"),
    "contract": Template("Contract", "contract"),
    "rationale": Template("Rationale", "fence"),
}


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


def render(kind, content, sha=None):
    """Produce an ordinary file, independent of Deck once written."""
    template = KINDS[kind]
    prefix = f"<!-- vr-commit: {sha} -->\n" if sha else ""
    if kind != "md":
        prefix += f"<!-- deck-kind: {kind} -->\n"
    if not template.block:
        _require(isinstance(content, str) and content.strip(), "Expected a Markdown document on stdin")
        return prefix + content
    _validate(kind, content)
    data = dict(content)
    title = html.escape(data["title"])
    if sha:
        data["commit"] = sha[:7]
    else:
        data.pop("commit", None)
    before, _, after = template.split()
    before = before.split("<title>")[0] + f"<title>{title}</title>" + before.split("</title>", 1)[1]
    # Prevent source strings containing closing script tags from ending the data block.
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False).replace("<", r"\u003c")
    return prefix + before + payload + after
