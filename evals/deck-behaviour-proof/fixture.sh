#!/usr/bin/env bash
set -euo pipefail
git init -q -b main
git config user.email eval@example.com
git config user.name eval
cat > receipt.py <<'P'
def receipt(items):
    lines = [f"{name} {price}" for name, price in items]
    return "\n".join(lines + [f"Total {sum(p for _, p in items)}"])


if __name__ == "__main__":
    print(receipt([("Coffee", 3.1), ("Cake", 4.2), ("Water", 1.1)]))
P
git add . && git commit -qm "Print a receipt"
git switch -qc columns
cat > receipt.py <<'P'
def receipt(items):
    lines = [f"{name:<10}{price:>6.2f}" for name, price in items]
    return "\n".join(lines + [f"{'Total':<10}{sum(p for _, p in items):>6.2f}"])


if __name__ == "__main__":
    print(receipt([("Coffee", 3.1), ("Cake", 4.2), ("Water", 1.1)]))
P
git commit -qam "Line up receipt prices"
git rev-parse HEAD > .git/original
