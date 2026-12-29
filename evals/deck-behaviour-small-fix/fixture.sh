. "$(dirname "$0")/../lib-fixture-deck.sh"
printf '# Reads and writes one notebok.\n' | cat - cli.py > c && mv c cli.py
git commit -qam "Describe the command"
(cd project/materials && cat *.md | sha256sum) > .git/before
