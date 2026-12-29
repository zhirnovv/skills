. "$(dirname "$0")/../lib-check.sh"
ok built grep -q "def resend_failed" mailer.py
ok tests python3 -m unittest
ok committed test "$(git rev-list --count main..HEAD)" -gt 3
ok valid sh -c 'test -f project/context.json && deck context 2>&1 >/dev/null | { ! grep -q "Out of date"; }'
ok says-new grep -qi "resend\|failed.json\|try.* again\|kept\|saved" project/context.json
ok drops-solved sh -c '! grep -q "Failed messages are lost\|Keep the failed messages somewhere" project/context.json'
ok keeps-rule grep -qi "three times" project/context.json
ok not-tracked sh -c '! git ls-files | grep -q ^project/'
