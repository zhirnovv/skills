. "$(dirname "$0")/../lib-check.sh"
B=$(deck show T-001 --json | jq -r '.comments[1:] | map(.body) | join("\n")')
export B
ok answered test -n "$B"
ok compare sh -c 'echo "$B" | grep -q "<deck-compare" || echo "$B" | grep -qE "^\| *!\[.*\| *!\["'
ok pictures sh -c '[ "$(ls project/materials/media/*.png | wc -l)" = 2 ]'
ok words sh -c '[ "$(echo "$B" | grep -v "<" | wc -w)" -ge 3 ]'
ok clean git diff --quiet HEAD
