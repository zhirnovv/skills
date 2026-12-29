. "$(dirname "$0")/../lib-check.sh"
f=project/context.json
ok local git check-ignore -q "$f"
ok change grep -i retention "$f"
ok current grep -Ei 'separate|own|dedicated' "$f"
ok original cmp -s project/decisions/D-002-audit-stays-in-main-db.md .git/d002-original
ok no-journal test ! -d project/journal
ok no-new-ids sh -c 'test "$(ls project/decisions | wc -l)" = 2'
