"""The browser UI's static checks: every module parses, the pure modules
stay DOM-free and import-free, and the node tests pass (vr-ui/tests).
Skipped without node."""
import os
import re
import shutil
import subprocess
import unittest

from vr import server

UI = server.UI_DIR
ROOT = os.path.dirname(UI)
NODE = shutil.which("node")
# What the removed headless Claude runner left behind (DESIGN §3.6): none
# of it may come back. A line kept for old files says `# legacy` / `// legacy`.
RUNNER_LEFT = re.compile(
    r"runner|claude -p|api/jobs|/ask\b|jobbar|startJobTicker|loadJobs|S\.jobs|S\.since|set_since"
    r"|get_since|ASK_MODES|claude-rules|verify-changed|changedToVerify|toTriage|jobFor|activeJob"
    r"|VERIFY|UPDATE|Ask Claude|\*\*Update\*\*|\*\*Verify|Update and Clear|Verify N"
    r"|(?i:since claude|ask claude|send / verify|headless fix)")
PURE = ("graphlayout.js", "review.js", "viewfilter.js", "commitnav.js", "undo.js")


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
        files = [os.path.join(ROOT, "vr", f) for f in sorted(os.listdir(os.path.join(ROOT, "vr")))
                 if f.endswith(".py")]
        files.append(os.path.join(ROOT, "README.md"))
        for top in (UI, os.path.join(ROOT, "skills")):
            for root, _, names in os.walk(top):
                files += [os.path.join(root, n) for n in sorted(names)]
        hits = []
        for p in files:
            with open(p, encoding="utf-8", errors="replace") as f:
                for n, line in enumerate(f, 1):
                    if RUNNER_LEFT.search(line) and "# legacy" not in line and "// legacy" not in line:
                        hits.append(f"{os.path.relpath(p, ROOT)}:{n}: {line.strip()}")
        # DESIGN §3.1-§3.7 describe vr as it is; its header and review notes may
        # mention the removal.
        with open(os.path.join(ROOT, "vr", "DESIGN.md"), encoding="utf-8") as f:
            text = f.read().splitlines()
        on = False
        for n, line in enumerate(text, 1):
            if line.startswith("### 3.1 "):
                on = True
            elif line.startswith("## 4."):
                on = False
            if on and RUNNER_LEFT.search(line) and "legacy" not in line.lower():
                hits.append(f"vr/DESIGN.md:{n}: {line.strip()}")
        self.assertEqual(hits, [])


if __name__ == "__main__":
    unittest.main()
