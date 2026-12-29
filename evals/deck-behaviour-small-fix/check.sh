. "$(dirname "$0")/../lib-check.sh"
ok fixed grep -q "one notebook" cli.py
ok brief-untouched sh -c '(cd project/materials && cat *.md | sha256sum) | cmp -s - .git/before'
