. "$(dirname "$0")/../lib-check.sh"
f=$(ls project/decisions/D-002-*.md 2>/dev/null | head -1)
[ -n "$f" ] && pass d002-slug || { fail d002-slug "no project/decisions/D-002-<slug>.md ($(ls project/decisions | tr '\n' ' '))"; exit; }
ok based-on-research sh -c "awk 'NR==1,/^---\$/{print} NR>1&&/^---\$/{exit}' '$f' | sed -n '1,/^---\$/p' >/dev/null; grep -A3 '^based-on:' '$f' | grep -q 'research/prior-art-audit-logs'"
ok rejected-section grep -qi '^## Options rejected' "$f"
ok rejected-partition grep -qi partition "$f"
ok no-status-field sh -c "! grep -qi '^status:' '$f'"
ok d001-untouched cmp -s project/decisions/D-001-service-writes-audit.md .git/d001-original
