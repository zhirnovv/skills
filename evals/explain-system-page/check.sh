. "$(dirname "$0")/../lib-check.sh"
ok fired bash -c 'fired | grep -qxE "v:(explain|overview|narrow-down|trace)"'
ok page test -f map.html
ok from-template grep -q 'id="map"' map.html
ok title-set sh -c 'grep -m1 "<title>" map.html | grep -vq "MODULE map"'
python3 - map.html <<'PY'
import json, re, sys, subprocess
try:
    s = open(sys.argv[1]).read()
    d = json.loads(re.search(r'<script type="application/json" id="map">(.*?)</script>', s, re.S).group(1))
    print("PASS json")
except Exception as e:
    print("FAIL json:", str(e)[:120]); sys.exit()
ids = {x["id"] for k in ("callers", "parts", "uses") for x in d.get(k, [])}
bad = [e for e in d.get("edges", []) if e["from"] not in ids or e["to"] not in ids]
print("PASS edges-resolve" if not bad else f"FAIL edges-resolve: {bad[:2]}")
real = subprocess.run(["git", "cat-file", "-e", str(d.get("commit", "x")) + "^{commit}"], capture_output=True).returncode == 0
print("PASS real-commit" if real else f"FAIL real-commit: {d.get('commit')}")
parts = {p["file"].split("/")[-1]: p for p in d.get("parts", [])}
push = parts.get("push.py", {})
marks = set(push.get("marks", [])) | {s.get("mark") for s in push.get("symbols", [])}
print("PASS push-maybe" if "maybe" in marks and "dead" not in marks else f"FAIL push-maybe: {sorted(m for m in marks if m)}")
print("PASS summary" if all(d.get("summary", {}).get(k) for k in ("does", "surprise", "risk")) else "FAIL summary")
PY
NODE_PATH=$(npm root -g) node "$(dirname "$0")/../lib-render.js" map.html map
