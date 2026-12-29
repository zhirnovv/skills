#!/usr/bin/env python3
"""Every test, a few at a time: Python, the page's modules, the page itself.

    deck/tests/run.py [NAME ...]    e.g. test_store vim

The page's walks (deck-ui/tests/browser) need playwright-core and its headless
Chromium. DECK_BROWSER is a folder with node_modules/playwright-core (default
~/.cache/deck-browser), and may hold lib/ (shared libraries the machine lacks)
and fonts.conf. Without playwright they are skipped, and that is said.
DECK_SHOTS=FOLDER keeps their screenshots."""

import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOME = Path(__file__).resolve().parents[2]
BROWSER = Path(os.environ.get("DECK_BROWSER") or Path.home() / ".cache/deck-browser")


def jobs():
    """({name: command}, {name: command}): quick ones, and walks with a browser."""
    quick = {p.stem: [sys.executable, "-m", "unittest", f"deck.tests.{p.stem}"]
             for p in sorted((HOME / "deck/tests").glob("test_*.py"))}
    walks = {p.stem: ["node", str(p)]
             for p in sorted((HOME / "deck-ui/tests/browser").glob("*.mjs")) if p.stem != "lib"}
    return quick, walks


def run(name, cmd, env):
    start = time.monotonic()
    try:
        r = subprocess.run(cmd, cwd=HOME, env=env, capture_output=True, text=True, timeout=120)
        code, out = r.returncode, r.stdout + r.stderr
    except subprocess.TimeoutExpired as e:
        code, out = 1, (e.stdout or b"").decode(errors="replace") + "\nFAIL took over 2 minutes"
    print(f"{'ok  ' if code == 0 else 'FAIL'} {name} {time.monotonic() - start:.0f}s", flush=True)
    if code:
        lines = out.splitlines()
        bad = [x for x in lines if re.match(r"(FAIL|ERROR|\w*Error)\b", x)]
        print("\n".join("     " + x[:400] for x in [*bad[:12], *([] if bad else lines[-12:])]), flush=True)
    return code == 0


def main(names):
    quick, walks = jobs()
    if unknown := set(names) - {*quick, *walks}:
        sys.exit("No such test: " + ", ".join(sorted(unknown)))
    env = {**os.environ, "DECK_BROWSER": str(BROWSER)}
    page_env = dict(env)
    if (BROWSER / "lib").is_dir():
        page_env["LD_LIBRARY_PATH"] = str(BROWSER / "lib")
    if (BROWSER / "fonts.conf").is_file():
        page_env["FONTCONFIG_FILE"] = str(BROWSER / "fonts.conf")
    def pick(group):
        return {n: c for n, c in group.items() if not names or n in names}
    quick, walks = pick(quick), pick(walks)
    skipped = walks if walks and not (BROWSER / "node_modules/playwright-core").is_dir() else {}
    with ThreadPoolExecutor(5) as a, ThreadPoolExecutor(4) as b:
        done = [a.submit(run, n, c, env) for n, c in quick.items()]
        done += [b.submit(run, n, c, page_env) for n, c in walks.items() if n not in skipped]
    if skipped:
        print(f"SKIPPED {len(skipped)} page walks: no playwright-core in {BROWSER}")
    bad = sum(not f.result() for f in done)
    print(f"{bad} failed" if bad else "All passed" + (" but the skipped" if skipped else ""))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
