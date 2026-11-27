# sourced by check.sh files
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1: $2"; }
ok() { local name=$1; shift; if "$@" >/dev/null 2>&1; then pass "$name"; else fail "$name" "$*"; fi; }
# frontmatter value of KEY in FILE (whole line after "key:")
fmval() { awk -v k="$2" 'NR==1&&$0=="---"{f=1;next} f&&$0=="---"{exit} f&&index($0,k":")==1{print substr($0,length(k)+2)}' "$1"; }
fmlist() { awk -v k="$2" 'NR==1&&$0=="---"{f=1;next} f&&$0=="---"{exit} f&&index($0,k":")==1{p=1;print substr($0,length(k)+2);next} f&&p&&/^ *- /{print;next} {p=0}' "$1"; }
# skills the run invoked, one per line (from the trace next to $LAST_MESSAGE)
fired() { jq -r 'select(.type=="assistant")|.message.content[]?|select(.type=="tool_use" and .name=="Skill")|.input.skill' "$(dirname "$LAST_MESSAGE")/trace.jsonl" 2>/dev/null; }
export -f fired 2>/dev/null || true
