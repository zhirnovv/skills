. "$(dirname "$0")/../lib-check.sh"
ok valid sh -c 'test -f project/context.json && deck context 2>&1 >/dev/null | { ! grep -q "Out of date"; }'
ok about-retries grep -qi "retr\|tried\|again" project/context.json
ok links-to-code grep -q "mailer.py#send" project/context.json
ok ignored git check-ignore -q project/context.json
ok clean git diff --quiet HEAD
ok no-new-commit test "$(git rev-list --count main..HEAD)" = 3
ok gives-link grep -Eq "https?://" "$LAST_MESSAGE"
ok no-commands sh -c '! grep -Eq "^ *(\\$ )?deck |\`deck " "$LAST_MESSAGE"'
