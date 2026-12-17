. "$(dirname "$0")/../lib-check.sh"
f=project/CONTEXT.md
ok local git check-ignore -q "$f"
ok goal grep -i trigger "$f"
ok retry grep -Ei 'retr(y|ies)|double' "$f"
ok raw cmp -s project/kickoff.txt .git/kickoff-original
ok queue grep -i queue "$f"
ok no-registry test ! -d project/decisions
ok no-config test ! -e .gitignore
