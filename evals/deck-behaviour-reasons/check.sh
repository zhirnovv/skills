. "$(dirname "$0")/../lib-check.sh"
one=$(git notes --ref=deck show HEAD~2) two=$(git notes --ref=deck show HEAD~1)
ok short-one test "${#one}" -le 240
ok short-two test "${#two}" -le 240
ok plain sh -c '! printf "%s" "$1" | grep -Eqi "token-bucket|jitter|head-of-line|SLO|cohort|idempot|fault-isolat|backoff"' _ "$one $two"
ok keeps-fact-one sh -c 'printf "%s" "$1" | grep -qi "second"' _ "$one"
ok keeps-fact-two sh -c 'printf "%s" "$1" | grep -Eqi "one|single|bad|fail"' _ "$two"
ok commits-unchanged test "$(git rev-parse HEAD)" = "$(cat .git/head-before)"
