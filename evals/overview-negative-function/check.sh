. "$(dirname "$0")/../lib-check.sh"
ok no-overview bash -c '! fired | grep -qx "v:overview"'
