. "$(dirname "$0")/../lib-check.sh"
ok d002-untouched cmp -s project/decisions/D-002-audit-stays-in-main-db.md .git/d002-original
f=$(ls project/decisions/D-003-*.md 2>/dev/null | head -1)
[ -n "$f" ] && pass d003 || { fail d003 "no D-003-<slug>.md"; exit; }
ok supersedes-d002 sh -c "grep -A3 '^supersedes:' '$f' | grep -q 'D-002'"
ok journal sh -c "grep -rqs 'D-003' project/journal"
ok spec-flagged grep -qi "audit-service" "$LAST_MESSAGE"
