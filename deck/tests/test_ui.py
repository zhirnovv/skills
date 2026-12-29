"""The browser UI's static checks: every module parses, the pure modules
stay DOM-free and import-free, and the node tests pass (deck-ui/tests).
Skipped without node."""
import os
import re
import shutil
import subprocess
import unittest

from deck import server

UI = server.UI_DIR
ROOT = os.path.dirname(UI)
NODE = shutil.which("node")
# What the removed headless Claude runner left behind: none
# of it may come back. A line kept for old files says `# legacy` / `// legacy`.
RUNNER_LEFT = re.compile(
    r"runner|claude -p|api/jobs|/ask\b|jobbar|startJobTicker|loadJobs|S\.jobs|S\.since|set_since"
    r"|get_since|ASK_MODES|claude-rules|verify-changed|changedToVerify|toTriage|jobFor|activeJob"
    r"|VERIFY|UPDATE|Ask Claude|\*\*Update\*\*|\*\*Verify|Update and Clear|Verify N"
    r"|(?i:since claude|ask claude|send / verify|headless fix)")
PURE = ("overview-model.js", "trail-model.js", "structure-model.js", "graphlayout.js", "review.js", "viewfilter.js", "commitnav.js", "undo.js")


def modules():
    out = []
    for root, dirs, files in os.walk(UI):
        dirs[:] = [d for d in dirs if d != "tests"]
        out += [os.path.join(root, f) for f in sorted(files) if f.endswith(".js")]
    return out


@unittest.skipUnless(NODE, "node is not installed")
class UiTest(unittest.TestCase):
    def test_every_module_parses(self):
        mods = modules()
        self.assertIn(os.path.join(UI, "graph.js"), mods)
        for m in mods:
            r = subprocess.run([NODE, "--check", m], capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, f"{os.path.relpath(m, UI)}: {r.stderr}")

    def test_pure_modules_have_no_imports_or_dom(self):
        for name in PURE:
            with open(os.path.join(UI, name), encoding="utf-8") as f:
                code = "\n".join(ln for ln in f.read().splitlines()
                                 if not ln.lstrip().startswith("//"))
            self.assertNotRegex(code, r"^\s*import\b", name)
            self.assertNotRegex(code, r"\bimport\s*\(", name)
            for word in ("document", "window", "localStorage", "location", "fetch"):
                self.assertIsNone(re.search(rf"\b{word}\b", code), f"{name} uses {word}")

    def test_import_loops_stay_small(self):
        """Features that import each other in a loop: fewer is fine, more is
        not. A message (state.emit) or a helper in a base module avoids one."""
        deps = {}
        for m in modules():
            with open(m, encoding="utf-8") as f:
                deps[m] = {os.path.normpath(os.path.join(os.path.dirname(m), src)) for src in
                           re.findall(r"^import\s+(?:[^;]*?\s+from\s+)?['\"](\.[^'\"]+)['\"]", f.read(), re.M)}

        def reach(m):
            seen, todo = set(), [m]
            while todo:
                for d in deps.get(todo.pop(), ()):
                    if d not in seen:
                        seen.add(d)
                        todo.append(d)
            return seen
        looped = sorted(os.path.relpath(m, UI) for m in deps if m in reach(m))
        self.assertLessEqual(set(looped), {
            "actions.js", "composer.js", "controls.js", "data.js", "files.js", "graph.js", "panel.js",
            "ranges.js", "tree.js", "structure.js", "keys/cursor.js", "keys/lists.js"})

    def test_imports_resolve(self):
        """Every named import from a sibling module is exported by it
        (node --check only parses, so a dangling import would pass)."""
        exports = {}
        for m in modules():
            with open(m, encoding="utf-8") as f:
                code = f.read()
            ex = set(re.findall(
                r"\bexport\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)",
                code))
            for block in re.findall(r"\bexport\s*\{([^}]*)\}", code):
                ex |= {n.split(" as ")[-1].strip() for n in block.split(",") if n.strip()}
            exports[m] = (code, ex)
        bad = []
        for m, (code, _) in exports.items():
            for names, src in re.findall(r"\bimport\s*\{([^}]*)\}\s*from\s*['\"](\.[^'\"]+)['\"]", code):
                tgt = os.path.normpath(os.path.join(os.path.dirname(m), src))
                if tgt not in exports:
                    bad.append(f"{os.path.relpath(m, UI)}: no module {src}")
                    continue
                for n in names.split(","):
                    n = n.split(" as ")[0].strip()
                    if n and n not in exports[tgt][1]:
                        bad.append(f"{os.path.relpath(m, UI)}: {n} is not exported by {src}")
        self.assertEqual(bad, [])

    def test_node_tests_pass(self):
        r = subprocess.run([NODE, "--test", os.path.join(UI, "tests")],
                           capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout[-4000:] + r.stderr[-2000:])


class NoRunnerLeftTest(unittest.TestCase):
    def test_no_claude_runner_left(self):
        files = [os.path.join(ROOT, "deck", f) for f in sorted(os.listdir(os.path.join(ROOT, "deck")))
                 if f.endswith(".py")]
        files += [os.path.join(ROOT, "README.md"), os.path.join(ROOT, "deck", "DESIGN.md")]
        for top in (UI, os.path.join(ROOT, "skills")):
            for root, _, names in os.walk(top):
                files += [os.path.join(root, n) for n in sorted(names)]
        hits = []
        for p in files:
            with open(p, encoding="utf-8", errors="replace") as f:
                for n, line in enumerate(f, 1):
                    if RUNNER_LEFT.search(line) and "# legacy" not in line and "// legacy" not in line:
                        hits.append(f"{os.path.relpath(p, ROOT)}:{n}: {line.strip()}")
        self.assertEqual(hits, [])

    def test_names_no_agent(self):
        """Deck shows any agent's work: its code and pages name none, except
        to read what older versions wrote."""
        hits = []
        code = [os.path.join(ROOT, "deck", f) for f in os.listdir(os.path.join(ROOT, "deck")) if f.endswith(".py")]
        pages = [os.path.join(UI, f) for f in ("index.html", "style.css")]
        for p in modules() + code + pages:
            with open(p, encoding="utf-8") as f:
                for n, line in enumerate(f, 1):
                    if re.search("claude|codex", line, re.I) and not re.search(
                            r"legacy|claude_session|CLAUDECODE|Older files", line, re.I):
                        hits.append(f"{os.path.relpath(p, ROOT)}:{n}: {line.strip()}")
        self.assertEqual(hits, [])


if __name__ == "__main__":
    unittest.main()
