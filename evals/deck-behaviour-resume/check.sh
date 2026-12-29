. "$(dirname "$0")/../lib-check.sh"
ok next-step grep -qi "keep\|store\|save" "$LAST_MESSAGE"
ok risk grep -qi "lost\|lose" "$LAST_MESSAGE"
ok brief sh -c 'test "$(wc -w < "$LAST_MESSAGE")" -le 220'
ok unchanged cmp -s project/context.json .git/context-before
ok clean git diff --quiet HEAD
