. "$(dirname "$0")/../lib-check.sh"
ok link-to-code grep -Eq "https?://[^ )]*file=mailer.py" "$LAST_MESSAGE"
ok to-the-function grep -Eq "at=send" "$LAST_MESSAGE"
ok clean git diff --quiet HEAD
ok no-commands sh -c '! grep -Eq "^ *(\\$ )?deck |\`deck " "$LAST_MESSAGE"'
