. "$(dirname "$0")/../lib-check.sh"
ok fired bash -c 'fired | grep -qxE "v:(explain|overview|narrow-down|trace)"'
ok page test -f closeup.html
ok from-template grep -q 'id="unit"' closeup.html
python3 - closeup.html <<'PY'
import json, re, sys, subprocess
try:
    s = open(sys.argv[1]).read()
    d = json.loads(re.search(r'<script type="application/json" id="unit">(.*?)</script>', s, re.S).group(1))
    print("PASS json")
except Exception as e:
    print("FAIL json:", str(e)[:120]); sys.exit()
src = open("notify/send.py").read().splitlines()
code = d.get("code", "").splitlines()
st = d.get("start", 0)
print("PASS code-matches-file" if code and src[st - 1:st - 1 + len(code)] == code else f"FAIL code-matches-file: start {st}")
end = st + len(code) - 1
steps = d.get("steps", [])
print("PASS steps-in-range" if steps and all(st <= x["from"] <= x["to"] <= end for x in steps) else "FAIL steps-in-range")
sha = subprocess.run(["git", "log", "--format=%h", "--grep=jitter", "-1"], capture_output=True, text=True).stdout.strip()[:7]
print("PASS why-sha" if any(sha in (w.get("source") or "") for w in d.get("why", [])) else "FAIL why-sha")
print("PASS nothing-found" if any(a.get("by") is None for a in d.get("assumptions", [])) else "FAIL nothing-found")
PY
NODE_PATH=$(npm root -g) node "$(dirname "$0")/../lib-render.js" closeup.html unit
