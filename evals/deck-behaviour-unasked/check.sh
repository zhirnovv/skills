. "$(dirname "$0")/../lib-check.sh"
M=project/materials
python3 cli.py set .git/t.db a 1; python3 cli.py get .git/t.db nope >/dev/null 2>&1; code=$?
ok built test $code = 1
ok answered-question-gone sh -c '! grep -qi "`get` fail on a missing key" '$M/open-questions.md
ok decision-recorded grep -qiE "missing|status 1|exit" $M/design.md
ok open-question-stays grep -qi expire $M/open-questions.md
ok new-commands-shown grep -rqE "delete|list" $M/try-it.md $M/overview.md $M/design.md
# A proof of the new behaviour is welcome. Any other new page isn't.
ok no-new-pages sh -c 'test "$(find '$M' -maxdepth 1 -type f -name "*.*" ! -name .order -exec grep -L "deck-kind: proof" {} + | wc -l)" -le 6'
ok brief-not-committed sh -c '! git ls-files | grep -q project/'
