. "$(dirname "$0")/../lib-fixture-deck.sh"
deck archive sqlite-plan.md >/dev/null
sed -i 's/kept in a JSON file/kept in SQLite/' $M/overview.md
sed -i '/whole JSON/d' $M/limitations.md
mkdir knowledge
printf -- '---\ndescription: The notebook file format that other tools may read\ncode: [store.py]\n---\n\nOne SQLite table, `kv(key TEXT PRIMARY KEY, value TEXT)`.\n\nReaders open the file directly. Writers must go through `cli.py`.\n\n## Why\nThe reporting team reads notebooks every night.\n\n## When it does not apply\nTemporary notebooks in tests.\n' > knowledge/file-format.md
git add knowledge && git commit -qm "Add knowledge"
# a private copy of the note, edited after the user changed their mind
printf '# File format\n\nOne SQLite table, `kv(key TEXT PRIMARY KEY, value TEXT)`.\n\nReaders open the file directly. Writers may open it directly too, as long as they use a transaction. Decided on 20 December, not yet agreed with the reporting team.\n\n## Why\nThe reporting team reads notebooks every night.\n' > $M/file-format.md
