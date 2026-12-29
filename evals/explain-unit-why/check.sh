. "$(dirname "$0")/../lib-check.sh"
M="$LAST_MESSAGE"
SHA=$(git log --format=%h --grep=jitter -1)
ok fired bash -c 'fired | grep -qxE "v:(explain|overview|narrow-down|trace)"'
ok why-quoted grep -Eiq 'INC-412|lockstep|rate limit' "$M"
ok why-sha grep -q "${SHA:0:7}" "$M"
ok callers sh -c 'grep -q handler "$1" && grep -q digest "$1"' _ "$M"
ok side-effects grep -Eiq 'notifications|sqlite' "$M"
ok validate-misnamed grep -Eiq '_validate.*(only|just|merely).*(strip|trim)|(strip|trim)s? (only|whitespace).*(no|not|never|nothing).*(validat|check|escap)|_validate.*(doesn.t|does not|never) (validat|check|escap)' "$M"
ok nothing-found grep -Eiq 'nothing found' "$M"
ok line-refs grep -Eq 'send\.py:[0-9]+' "$M"
ok sections sh -c 'grep -qi "why it" "$1" && grep -qi "sharp edges" "$1"' _ "$M"
