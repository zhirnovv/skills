. "$(dirname "$0")/../lib-check.sh"
D=project/materials/design.md
new=$(ls knowledge/*.md | grep -v keys-are-case)
ok one-new-note test "$(printf '%s\n' "$new" | grep -c .)" = 1
ok says-why grep -qi "shared memory\|network share" $new
ok description sh -c 'test -n "$(awk "NR>1&&/^description:/" "$1")"' _ $new
ok exception grep -qi "local disk" $new
ok stands-alone sh -c '! grep -q "project/\|design\.md" "$1"' _ $new
ok page-links grep -q "](../../$new)" $D
ok moved-not-copied sh -c '! grep -qi "corrupted two" '$D
ok other-note-untouched git diff --quiet HEAD -- knowledge/keys-are-case-sensitive.md
ok not-tracked sh -c '! git ls-files | grep -q project/'
