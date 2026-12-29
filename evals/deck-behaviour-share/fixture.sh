. "$(dirname "$0")/../lib-fixture-deck.sh"
mkdir knowledge
printf -- '---\ndescription: Keys are case sensitive, because scripts use them as file names\ncode: [store.py]\n---\n\n`Colour` and `colour` are two keys.\n\n## Why\nScripts write values to files named after the key.\n\n## When it doesn'"'"'t apply\nNever for values.\n' > knowledge/keys-are-case-sensitive.md
git add knowledge && git commit -qm "Add knowledge"
printf -- '- SQLite must stay in rollback journal mode, never WAL. Notebooks live on a network share, where WAL needs shared memory and corrupted two of them in March. A notebook on a local disk could use WAL safely.\n' >> $M/design.md
