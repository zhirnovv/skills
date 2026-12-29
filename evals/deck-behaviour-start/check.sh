. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok fired bash -c 'fired | grep -qx "v:deck"'
ok pages test -f $M/overview.md -a -f $M/try-it.md
ok no-commands sh -c '! grep -rnE "python3 |(^|[^a-z])sh$|\`(deck|vr|git) [a-z]" '$M' --include="*.md"'
ok no-command-in-reply sh -c '! grep -qE "\`(deck|vr) [a-z]" "$1"' _ "$LAST_MESSAGE"
ok not-committed sh -c '! git ls-files | grep -q project/'
