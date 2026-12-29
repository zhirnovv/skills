. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok merged grep -q "def delete" store.py
ok worktree-gone test ! -e .git/wt
ok branch-decision-kept grep -qi "missing key is not an error\|cleanup scripts" $M/design.md
ok main-decision-kept grep -qi "plain .*sqlite3" $M/design.md
ok reference-moved test -f $M/file-format.md
ok not-committed sh -c '! git ls-files | grep -q project/'
