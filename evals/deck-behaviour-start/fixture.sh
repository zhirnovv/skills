#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
cat > app.py <<'P'
"""Shared shopping list. One page, one SQLite file, no accounts."""
import html
import os
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs

DB = os.environ.get("LIST_DB", "list.db")


class Page(BaseHTTPRequestHandler):
    def do_GET(self):
        with sqlite3.connect(DB) as db:
            db.execute("CREATE TABLE IF NOT EXISTS items (name TEXT)")
            rows = db.execute("SELECT name FROM items").fetchall()
        items = "".join(f"<li>{html.escape(r[0])}</li>" for r in rows)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(f"<ul>{items}</ul><form method=post><input name=item><button>Add</button></form>".encode())

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"])).decode()
        with sqlite3.connect(DB) as db:
            db.execute("INSERT INTO items VALUES (?)", (parse_qs(body)["item"][0],))
        self.send_response(303)
        self.send_header("Location", "/")
        self.end_headers()


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(os.environ.get("PORT", 8000))), Page).serve_forever()
P
printf '# Shopping list\n\nRun `python3 app.py` and open http://localhost:8000.\n' > README.md
git add . && git commit -qm "Shared shopping list"
