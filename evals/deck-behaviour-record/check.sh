. "$(dirname "$0")/../lib-check.sh"
f=project/context.json
ok local git check-ignore -q "$f"
ok rationale grep -i retention "$f"
ok alternative grep -i partition "$f"
ok original cmp -s project/decisions/D-001-service-writes-audit.md .git/d001-original
ok no-new-ids sh -c 'test "$(ls project/decisions | wc -l)" = 1'
