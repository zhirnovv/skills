. "$(dirname "$0")/../lib-check.sh"
M=project/materials
ok in-design grep -qi expir $M/design.md
ok reason-kept grep -qiE "rely|depend|old values|still" $M/design.md
ok off-questions sh -c '! grep -qi expire '$M/open-questions.md
ok other-question-stays grep -qi "missing key" $M/open-questions.md
ok no-new-pages sh -c 'test "$(find '$M' -name "*.md" | wc -l)" -le 6'
