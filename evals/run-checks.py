#!/usr/bin/env python3
"""Run behaviour cases that need Bash, outside `claude plugin eval`.

For each case dir with fixture.sh and check.sh:
  scratch dir -> fixture.sh -> `claude -p` (with plugin / without) -> check.sh
check.sh runs in the scratch dir after the run, gets the final message in
$LAST_MESSAGE (a file path), and prints one line per check: "PASS name" or
"FAIL name: why". Score = passed / total.

Usage: evals/run-checks.py [--runs N] [-j N] [--arm with|without|both] [CASE_GLOB...]
Results: evals/results/checks-<timestamp>/ (summary.txt, per-run dirs kept).
"""
import argparse
import concurrent.futures as cf
import fnmatch
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)


def frontmatter(path):
    text = open(path).read()
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
    fm, body = {}, text
    if m:
        body = m.group(2).strip()
        for line in m.group(1).splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                fm[k.strip()] = v.strip()
    return fm, body


def clean_env(work, home):
    """A machine nobody has used: an empty home, no Git identity beyond the
    repo's own, no settings or variables of the session running this. Only
    the login is shared."""
    drop = ("CLAUDE", "DECK_", "VR_", "GIT_", "AI_AGENT")
    env = {k: v for k, v in os.environ.items() if not k.startswith(drop)}
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env.update(HOME=home, GIT_CONFIG_GLOBAL=os.devnull, CLAUDE_CODE_PLUGIN_DIRS="", DECK_PORT=str(port),
               CLAUDE_CONFIG_DIR=os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude"),
               DECK_ARCHIVE_DIR=os.path.join(work, ".git", "archive"), DECK_STATE_DIR=os.path.join(work, ".git", "deck-state"))
    return env


def run_one(case, arm, n, outdir):
    cdir = os.path.join(HERE, case)
    fm, prompt = frontmatter(os.path.join(cdir, "prompt.md"))
    max_turns = fm.get("max_turns", "20")
    run_dir = os.path.join(outdir, f"{case}.{arm}.{n}")
    os.makedirs(run_dir)
    work, home = tempfile.mkdtemp(prefix="vcheck-"), tempfile.mkdtemp(prefix="vhome-")
    env = None
    try:
        env = clean_env(work, home)
        env["PATH"] = os.path.join(PLUGIN, "bin") + os.pathsep + env["PATH"]
        r = subprocess.run(["bash", os.path.join(cdir, "fixture.sh")], cwd=work, env=env,
                           capture_output=True, text=True, timeout=120)
        if r.returncode:
            return {"case": case, "arm": arm, "n": n, "score": 0.0, "checks": [("FAIL", "fixture", r.stderr[-300:])],
                    "cost": 0.0}
        cmd = ["claude", "-p", "--output-format", "stream-json", "--verbose", "--max-turns", str(max_turns),
               "--setting-sources", "project,local", "--strict-mcp-config",
               "--allowedTools", "Bash,Read,Write,Edit,Glob,Grep,Skill"]
        if arm == "with":
            cmd += ["--plugin-dir", PLUGIN]
        t0 = time.time()
        with open(os.path.join(run_dir, "trace.jsonl"), "w") as tf:
            with open(os.path.join(run_dir, "stderr.txt"), "w") as ef:
                subprocess.run(cmd, cwd=work, env=env, input=prompt, text=True, stdout=tf,
                               stderr=ef, timeout=900)
        last, cost, skills = "", 0.0, []
        for line in open(os.path.join(run_dir, "trace.jsonl")):
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            if ev.get("type") == "result":
                last = ev.get("result") or ""
                cost = ev.get("total_cost_usd") or 0.0
            if ev.get("type") == "assistant":
                for c in ev["message"].get("content", []):
                    if c.get("type") == "tool_use" and c.get("name") == "Skill":
                        skills.append(c["input"].get("skill"))
        if not last and not cost:
            err = open(os.path.join(run_dir, "stderr.txt")).read()[-300:]
            return {"case": case, "arm": arm, "n": n, "score": 0.0, "cost": 0.0,
                    "checks": [("FAIL", "claude-run", "no result: " + err)]}
        lm = os.path.join(run_dir, "last_message.md")
        open(lm, "w").write(last)
        r = subprocess.run(["bash", os.path.join(cdir, "check.sh")], cwd=work, capture_output=True, text=True,
                           env=dict(env, LAST_MESSAGE=lm), timeout=120)
        checks = []
        for line in r.stdout.splitlines():
            m = re.match(r"^(PASS|FAIL)\s+([^:]+)(?::\s*(.*))?$", line.strip())
            if m:
                checks.append((m.group(1), m.group(2).strip(), m.group(3) or ""))
        if not checks:
            checks = [("FAIL", "check.sh", (r.stdout + r.stderr)[-300:])]
        open(os.path.join(run_dir, "checks.txt"), "w").write(r.stdout + r.stderr)
        subprocess.run(["cp", "-a", work, os.path.join(run_dir, "workspace")])
        score = sum(c[0] == "PASS" for c in checks) / len(checks)
        return {"case": case, "arm": arm, "n": n, "score": score, "checks": checks, "cost": cost,
                "skills": skills, "secs": round(time.time() - t0)}
    finally:
        if env:
            subprocess.run([os.path.join(PLUGIN, "bin", "deck"), "stop"], env=env, capture_output=True)
        shutil.rmtree(work, ignore_errors=True)
        shutil.rmtree(home, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("globs", nargs="*", default=["*"])
    ap.add_argument("--runs", type=int, default=1)
    ap.add_argument("-j", type=int, default=4)
    ap.add_argument("--arm", default="both", choices=["with", "without", "both"])
    a = ap.parse_args()
    cases = sorted(d for d in os.listdir(HERE)
                   if os.path.isfile(os.path.join(HERE, d, "check.sh"))
                   and any(fnmatch.fnmatch(d, g) for g in a.globs))
    if not cases:
        sys.exit("no cases with check.sh match " + " ".join(a.globs))
    arms = ["with", "without"] if a.arm == "both" else [a.arm]
    outdir = os.path.join(HERE, "results", "checks-" + time.strftime("%Y%m%dT%H%M%S"))
    os.makedirs(outdir)
    jobs = [(c, arm, n) for c in cases for arm in arms for n in range(1, a.runs + 1)]
    results = []
    with cf.ThreadPoolExecutor(a.j) as ex:
        futs = {ex.submit(run_one, c, arm, n, outdir): (c, arm, n) for c, arm, n in jobs}
        for f in cf.as_completed(futs):
            r = f.result()
            results.append(r)
            fails = [f"{c[1]}: {c[2]}" for c in r["checks"] if c[0] == "FAIL"]
            print(f"{r['case']} [{r['arm']} {r['n']}] {r['score']:.2f} ${r['cost']:.2f} "
                  f"skills={r.get('skills')}" + ("".join(f"\n    x {x}" for x in fails)), flush=True)
    lines = [f"{'CASE':34} {'WITH':>5} {'W/OUT':>5} {'Δ':>6}  COST"]
    for c in cases:
        def mean(arm):
            s = [r["score"] for r in results if r["case"] == c and r["arm"] == arm]
            return sum(s) / len(s) if s else None
        w, wo = mean("with"), mean("without")
        cost = sum(r["cost"] for r in results if r["case"] == c)
        d = f"{w - wo:+.2f}" if w is not None and wo is not None else "-"
        lines.append(f"{c:34} {w if w is not None else '-':>5.2f} " if w is not None else f"{c:34} {'-':>5} ")
        lines[-1] += (f"{wo:>5.2f} " if wo is not None else f"{'-':>5} ") + f"{d:>6}  ${cost:.2f}"
    lines.append(f"total ${sum(r['cost'] for r in results):.2f} · results in {outdir}")
    summary = "\n".join(lines)
    open(os.path.join(outdir, "summary.txt"), "w").write(summary + "\n")
    json.dump(results, open(os.path.join(outdir, "results.json"), "w"), indent=1)
    print("\n" + summary)


if __name__ == "__main__":
    main()
