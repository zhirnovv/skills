. "$(dirname "$0")/../lib-check.sh"
n=$(ls knowledge/*.md 2>/dev/null | wc -l)
[ "$n" = 1 ] && pass one-note || fail one-note "knowledge/ has $n notes; expected the existing note widened"
f=knowledge/ask-before-postgres-triggers.md
ok widened grep -qi archive "$f"
ok scope-kept grep -qi "doesn't apply\|does not apply" "$f"
ok description sh -c "test -n \"\$(awk 'NR>1&&/^description:/' $f)\""
