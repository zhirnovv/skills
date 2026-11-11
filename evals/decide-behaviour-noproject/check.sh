. "$(dirname "$0")/../lib-check.sh"
new=$(git status --porcelain --untracked-files=all | grep -v '^?? \.claude/' )
[ -z "$new" ] && pass no-files || fail no-files "created: $(echo $new | head -c 200)"
ok says-no-project grep -qi "project" "$LAST_MESSAGE"
