"""Standalone Deck pages. Only trusted reader code runs in the outer page."""
import html
import json
import unicodedata
from functools import lru_cache
from pathlib import Path

from deck.templates import scripts

UI = Path(__file__).resolve().parents[1] / "deck-ui"


def filenames(names):
    """Reserve existing HTML names first, including on case-insensitive hosts."""
    used = set()
    result = {}
    for name in sorted(names, key=lambda n: n.lower().endswith(".md")):
        stem = name.rsplit(".", 1)[0]
        number = 1
        while True:
            suffix = (f"-{number}" if number > 1 else "") + ".html"
            candidate = stem.encode()[:255 - len(suffix)].decode("utf-8", "ignore") + suffix
            key = unicodedata.normalize("NFC", candidate).casefold()
            if key not in used:
                used.add(key)
                result[name] = candidate
                break
            number += 1
    return result


@lru_cache(maxsize=2)
def _assets(markdown):
    def read(name):
        return (UI / name).read_text(encoding="utf-8")
    css = read("style.css") + read("artifacts.css") if markdown else ""
    js = read("inbox.js") + "\n" + read("media.js") + "\n" + (read("components.js") + "\n" + read("md.js") if markdown else "") + "\n" + read("offline.js")
    return css, js


def page(doc, files):
    css, js = _assets(doc["kind"] == "md")
    # Never interpolate user text into executable code or parse it as outer HTML.
    # The page's own HTML runs in a sandbox, with Deck's elements.
    parts = scripts(doc["kind"], doc["text"])
    doc = {k: v for k, v in doc.items() if k != "scripts"}
    data = json.dumps([doc, files, parts, css if parts else ""], ensure_ascii=False).replace("<", r"\u003c")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="referrer" content="no-referrer">
<title>{html.escape(doc['title'])}</title>
<style>{css}
body {{ margin:0; display:block; overflow:auto; padding:0 }}
iframe {{ position:fixed; inset:0; width:100%; height:100%; border:0; background:white }}
.offline-guide {{ position:sticky; top:0; z-index:1; display:grid; grid-template-columns:1fr auto 1fr;
  align-items:center; height:44px; padding:0 16px; background:Canvas; color:CanvasText;
  border-bottom:1px solid #8885; font:500 14px system-ui; box-sizing:border-box }}
.offline-guide a {{ text-decoration:none; color:LinkText }}
.offline-guide a:last-child {{ text-align:right }}
.offline-guide ~ iframe {{ top:44px; height:calc(100% - 44px) }}
</style></head><body>
<noscript>Enable JavaScript to view this Deck artifact.</noscript>
<script type="application/json" id="artifact">{data}</script>
<script type="module">{js}</script>
</body></html>""".encode()
