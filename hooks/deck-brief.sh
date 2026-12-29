#!/bin/sh
# Tell a new session that this worktree has a branch overview or a Deck brief.
# Silent otherwise.
# Prints fixed text only, never the contents or names of local files.
cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null || exit 0
top=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
brief() {
    for page in overview try-it design open-questions limitations; do
        [ -f "$1/project/materials/$page.md" ] && return 0
    done
    return 1
}
if grep -q '^  "title": "",$' "$top/project/context.json" 2>/dev/null; then
    echo "This branch has an empty overview in Deck. When you finish a feature, behaviour change or decision, load the v:deck skill and fill the overview in before your final reply. Skip it for questions and small fixes."
elif [ -f "$top/project/context.json" ]; then
    echo "This branch has an overview in Deck. To catch up on the branch, load the v:deck skill and run deck; keep the answer as short as the overview. When you finish a feature, behaviour change or decision, load it and update the overview before your final reply. Skip it for questions about code and small fixes."
fi
if brief "$top"; then
    echo "This worktree has a Deck brief in project/materials/, which Git ignores. When you finish a feature, behaviour change or decision, load the v:deck skill and update the brief before your final reply. Do the same before merging a branch or removing a worktree. Skip it for questions and small fixes."
    exit 0
fi
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 0
main=${common%/.git}
if [ "$main" != "$common" ] && [ "$main" != "$top" ] && brief "$main"; then
    echo "The main worktree has a Deck brief and this worktree has no copy yet. Before finishing a feature, behaviour change or decision here, load the v:deck skill to carry the brief over and update it."
fi
exit 0
