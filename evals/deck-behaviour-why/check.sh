. "$(dirname "$0")/../lib-check.sh"
ok gives-reason grep -qi "one second\|1 second\|1s\|within a second" "$LAST_MESSAGE"
ok names-provider grep -qi "provider" "$LAST_MESSAGE"
ok clean git diff --quiet HEAD
ok no-files test ! -e project/context.json
