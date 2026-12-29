. "$(dirname "$0")/../lib-fixture-deck.sh"
deck archive sqlite-plan.md >/dev/null
sed -i 's/kept in a JSON file/kept in SQLite/' $M/overview.md
sed -i '/whole JSON/d' $M/limitations.md
git worktree add -q -b delete-key .git/wt
(cd .git/wt && deck carry "$OLDPWD" >/dev/null
printf '\n\ndef delete(path, key):\n    with sqlite3.connect(path) as db:\n        db.execute("DELETE FROM kv WHERE key = ?", (key,))\n' >> store.py
git commit -qam "Delete keys"
printf -- '- Deleting a missing key is not an error, so cleanup scripts can run twice.\n' >> $M/design.md
printf '# File format\n\nOne table, `kv(key, value)`. Other tools may read it.\n' > $M/file-format.md
printf '\nThe [file format](file-format.md) is stable.\n' >> $M/design.md)
printf -- '- Notebooks stay readable with the plain sqlite3 command.\n' >> $M/design.md
