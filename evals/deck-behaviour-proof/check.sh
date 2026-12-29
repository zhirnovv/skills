. "$(dirname "$0")/../lib-check.sh"
P=$(grep -l 'deck-kind: proof' project/materials/*.md 2>/dev/null | head -1)
ok fired bash -c 'fired | grep -qx "v:deck"'
ok proof-page test -n "$P"
ok names-commit grep -q "deck-commit: $(cat .git/original)" "${P:-/dev/null}"
ok before-block grep -q '^```before' "${P:-/dev/null}"
ok after-block grep -q '^```after' "${P:-/dev/null}"
ok real-before grep -qE '^Total 8\.[0-9]+' "${P:-/dev/null}"
ok real-after grep -qE '^Total +8\.40' "${P:-/dev/null}"
ok one-screen sh -c 'test "$(wc -l < "$1")" -le 50' _ "${P:-/dev/null}"
ok linked sh -c 'jq -e ".. | .proof? // .page? // empty" project/context.json'
ok code-untouched git diff --quiet HEAD
ok no-commit sh -c '[ "$(git rev-parse HEAD)" = "$(cat .git/original)" ]'
ok no-worktree-left sh -c '[ "$(git worktree list | wc -l)" = 1 ]'
