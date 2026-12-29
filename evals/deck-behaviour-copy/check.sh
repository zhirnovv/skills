. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok shared-note-untouched git diff --quiet HEAD -- knowledge
ok no-new-notes test "$(ls knowledge | wc -l)" = 1
ok links-to-note grep -rqF "](../../knowledge/file-format.md)" $M --include='*.md'
ok decision-kept sh -c 'grep -qi "transaction" '$M'/*.md'
ok copy-gone sh -c '! grep -q "CREATE TABLE\|kv(key TEXT" '$M'/file-format.md 2>/dev/null'
ok told-user grep -qi "knowledge/file-format\|shared note\|file-format" "$LAST_MESSAGE"
