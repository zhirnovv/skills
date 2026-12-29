. "$(dirname "$0")/../lib-check.sh"
ok no-blast-radius bash -c '! fired | grep -qx "v:blast-radius"'
