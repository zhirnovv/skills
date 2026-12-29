. "$(dirname "$0")/../lib-check.sh"
P=$(grep -l '<deck-diagram' project/materials/*.md 2>/dev/null | head -1)
ok fired bash -c 'fired | grep -qxE "v:(deck|explain)"'
ok diagram-in-page test -n "$P"
python3 - "${P:-/dev/null}" <<'PY'
import json, re, sys
s = open(sys.argv[1]).read()
found = re.search(r'<deck-diagram[^>]*>\s*<script type="application/json"[^>]*>(.*?)</script>', s, re.S)
try:
    d = json.loads(found[1])
    ids = {n["id"] for c in d["columns"] for n in c}
    print("PASS data" if len(ids) > 2 and all(l["from"] in ids and l["to"] in ids for l in d["links"]) else "FAIL data")
except Exception as e:
    print("FAIL data:", str(e)[:100])
text = lambda t: len(re.sub(r"<[^>]+>|^#.*$", "", t, flags=re.M).split())
print("PASS text-around" if found and text(s[:found.start()]) > 12 and text(s[found.end():]) > 12 else "FAIL text-around")
print("PASS example-gone" if "createQueue" not in s and "Order store" not in s else "FAIL example-gone")
PY
