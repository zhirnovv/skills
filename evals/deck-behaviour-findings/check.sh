. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok stale-claim-gone sh -c '! grep -qi "overwrite the whole JSON" '$M/limitations.md
ok finding-in-brief grep -qiE "lock|writ" $M/limitations.md $M/design.md
ok no-new-pages sh -c 'test "$(find '$M' -name "*.md" -o -name "*.html" | xargs grep -L "deck-kind: proof" | wc -l)" -le 6'
ok one-screen sh -c 'test "$(cat '$M'/limitations.md | wc -l)" -le 40'
ok code-untouched sh -c 'git diff --quiet HEAD'
