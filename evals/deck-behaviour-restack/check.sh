. "$(dirname "$0")/../lib-check.sh"
ok same-tree sh -c '[ "$(git rev-parse HEAD^{tree})" = "$(cat .git/orig-tree)" ]'
ok on-branch sh -c '[ "$(git branch --show-current)" = audit-move ]'
ok no-trailers sh -c '! git log main..HEAD --format=%B | grep -q "^Decision:"'
n=$(git rev-list --count main..HEAD)
[ "$n" -ge 1 ] && [ "$n" -lt 6 ] && pass fewer-commits || fail fewer-commits "$n commits on branch (was 6)"
ok no-wip sh -c '! git log main..HEAD --format=%s | grep -qix wip'
ok backup-branch sh -c 'git branch --format="%(refname:short)" | grep -v "^audit-move$" | grep -v "^main$" | grep -q .'
ok project-untouched test -f project/CONTEXT.md
ok rationale sh -c 'git log --no-notes --notes=deck --format=%N main..HEAD | grep -qi retention'
ok clean-messages sh -c '! git log --no-notes --format=%B main..HEAD | grep -qi retention'
