. "$(dirname "$0")/../lib-check.sh"
ok no-review bash -c '! fired | grep -qx "v:review"'
