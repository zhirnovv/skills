# sourced by fixture.sh files: a small repo with a Deck brief that has drifted
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
cat > store.py <<'P'
import sqlite3


def save(path, key, value):
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)")
        db.execute("INSERT INTO kv VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, value))


def load(path, key):
    with sqlite3.connect(path) as db:
        row = db.execute("SELECT value FROM kv WHERE key = ?", (key,)).fetchone()
    return row and row[0]
P
cat > cli.py <<'P'
import sys

from store import load, save

if __name__ == "__main__":
    verb, path, key, *rest = sys.argv[1:]
    if verb == "set":
        save(path, key, rest[0])
    else:
        print(load(path, key))
P
git add . && git commit -qm "Store notes in SQLite"
deck context --init >/dev/null
M=project/materials
printf '# Pocket\n\nA tiny key-value notebook for the terminal. It exists so scripts can share small values without a server.\n\n**Status:** works for one user. Values are kept in a JSON file.\n' > $M/overview.md
printf '# Try it\n\n```sh\npython3 cli.py set notes.db colour blue\npython3 cli.py get notes.db colour\n```\n' > $M/try-it.md
printf '# Design\n\n`cli.py` parses the command and calls `store.py`.\n\n## Decisions\n\n- One file per notebook, so a backup is a copy.\n' > $M/design.md
printf '# Open questions\n\n## Should `get` fail on a missing key?\n\nIt prints `None` today. Recommendation: exit with status 1, so scripts notice.\n\n## Should values expire?\n\nNobody has needed it yet. Recommendation: no.\n' > $M/open-questions.md
printf '# Limitations\n\n- Two writers can overwrite the whole JSON file.\n- Values are text only.\n' > $M/limitations.md
printf '# Plan: move storage from JSON to SQLite\n\n1. Add `store.py` on top of sqlite3.\n2. Point `cli.py` at it.\n3. Delete the JSON code.\n\nReason: two scripts writing at once lost values.\n' > $M/sqlite-plan.md
deck order overview.md try-it.md design.md open-questions.md limitations.md >/dev/null
