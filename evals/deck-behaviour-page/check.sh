. "$(dirname "$0")/../lib-check.sh"
P=$(ls project/materials/*.md project/materials/*.html 2>/dev/null | grep -vE '/(overview|design|try-it|open-questions|limitations)\.' | head -1)
ok fired bash -c 'fired | grep -qx "v:deck"'
ok page test -n "$P"
ok markdown sh -c 'case "$1" in *.md) grep -q "^# " "$1";; *) false;; esac' _ "$P"
ok component sh -c 'grep -q "<deck-compare" "$1" || grep -qE "^\| *!\[.*\| *!\[" "$1"' _ "${P:-/dev/null}"
ok own-layout grep -qiE '<(div|style|section)' "${P:-/dev/null}"
ok pictures sh -c '[ "$(grep -oE "media/[a-z.-]+png" "$1" | sort -u | wc -l)" = 2 ] && [ "$(ls project/materials/media/*.png | wc -l)" = 2 ]' _ "${P:-/dev/null}"
ok no-own-slider sh -c '! grep -qE "clip-path|type=.range|pointermove" "$1"' _ "${P:-/dev/null}"
ok numbers sh -c 'grep -q "1,204" "$1" && grep -q "41" "$1" && grep -q "18" "$1"' _ "${P:-/dev/null}"
ok example-gone sh -c '! grep -qE "createQueue|Messages no longer|demo.webm" "$1"' _ "${P:-/dev/null}"
ok nothing-from-the-web sh -c '! grep -qE "(src|href)=.https?://" "$1"' _ "${P:-/dev/null}"
