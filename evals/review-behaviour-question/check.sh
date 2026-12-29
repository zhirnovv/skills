. "$(dirname "$0")/../lib-check.sh"
ok answered jq -e '.resolution.kind == "answered"' < <(deck show T-001 --json)
ok why grep -Ei 'multiple|several|more than one|distinct' project/reviews/retries/threads/T-001-*.md
ok waiting jq -e '.status == "open"' < <(deck show T-002 --json)
ok untouched sh -c 'test "$(grep -c "^## c" project/reviews/retries/threads/T-002-*.md)" = 1'
ok clean git diff --quiet HEAD
ok no-commit sh -c '[ "$(git rev-parse HEAD)" = "$(cat .git/original)" ]'
