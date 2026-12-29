. "$(dirname "$0")/../lib-check.sh"
ok no-explain bash -c '! fired | grep -qxE "v:(explain|overview|narrow-down|trace)"'
