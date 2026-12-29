#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
mkdir shots
python3 - <<'P'
import struct, zlib
def png(path, rgb):
    w, h = 600, 400
    part = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    rows = (b"\0" + bytes((245, 245, 250)) * 200 + bytes(rgb) * 200 + bytes((245, 245, 250)) * 200) * h
    open(path, "wb").write(b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + part(b"IDAT", zlib.compress(rows)) + part(b"IEND", b""))
png("shots/old.png", (180, 180, 180))
png("shots/new.png", (30, 140, 90))
P
printf 'Clicks on the button: 1,204 a day\nTime to pay: 41 s\nAbandoned carts: 18%%\n' > numbers.txt
git add . && git commit -qm "Checkout button"
git switch -qc button
echo 'button { background: #1e8c5a }' > button.css
git add . && git commit -qm "Make the checkout button green"
deck --as user comment --path button.css --lines 1 --body 'How does this look next to the old one? The screenshots are in shots/, show me here.'
