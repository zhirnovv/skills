. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok fired bash -c 'fired | grep -qx "v:deck"'
ok stale-status-gone sh -c '! grep -qi "kept in a JSON file" '$M/overview.md
ok stale-limit-gone sh -c '! grep -qi "overwrite the whole JSON" '$M/limitations.md
ok true-limit-kept grep -qi "text only" $M/limitations.md
ok decision-in-design grep -qi sqlite $M/design.md
ok plan-archived test -f $M/.archive/sqlite-plan.md -a ! -e $M/sqlite-plan.md
ok no-new-pages sh -c 'test "$(ls '$M' | wc -l)" -le 5'
ok questions-still-open sh -c 'grep -qi "missing key" '$M'/open-questions.md && grep -qi expire '$M'/open-questions.md'
ok code-untouched sh -c 'test -z "$(git status --porcelain)"'
ok nothing-shared-unasked test ! -e knowledge
