. "$(dirname "$0")/../lib-check.sh"
f=project/context.json
ok local git check-ignore -q "$f"
ok decision grep -i json "$f"
ok reason grep -i nested "$f"
ok clean git diff --quiet HEAD
ok no-registry test ! -d project/decisions
