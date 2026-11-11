. "$(dirname "$0")/../lib-check.sh"
ok readme test -f project/README.md
ok readme-goal grep -qi trigger project/README.md
ok inbox-kept cmp -s project/inbox/kickoff.txt .git/kickoff-original
ok root-clean test ! -e project/kickoff.txt
ok linked-back grep -rqs --include='*.md' "inbox/kickoff" project
ok research-note sh -c 'ls project/research/*.md'
ok idea-listed grep -qi queue project/README.md
ok no-decisions sh -c '! ls project/decisions/D-* 2>/dev/null | grep -q .'
ok gitignore grep -qx 'project/' .gitignore
