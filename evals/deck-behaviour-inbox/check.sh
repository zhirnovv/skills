. "$(dirname "$0")/../lib-check.sh"
f=project/context.json
ok local git check-ignore -q "$f"
ok goal grep -i trigger "$f"
ok retry grep -rEiq 'retr(y|ies)|double|twice' "$f" project/materials
ok raw cmp -s project/kickoff.txt .git/kickoff-original
ok queue grep -rqi queue "$f" project/materials
ok no-registry test ! -d project/decisions
ok no-config test ! -e .gitignore
