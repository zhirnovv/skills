---
name: finalize
description: Finish a project branch for merge: promote lasting decisions to knowledge, restack the commits into a few deployable chunks, and strip the Decision trailers, proving the final tree is unchanged. Use for "finalize the project", "restack these commits", "clean up the branch history before merge".
---

# Finalize

Read `../../references/kb.md` (relative to this skill's base directory)
for the format and commands. This rewrites branch history: show the plan
and get a yes before step 3.

## 1. Promote

For each decision still in force, ask: is this true beyond this project?
A choice of library, a pattern to follow, a trap found on the way usually
is; a sequencing or scope call usually isn't. Offer candidates as
`v:knowledge` describes, with `code:` set to the paths its commits touched
(`v-kb commits D-NNN`, then `git show --stat` on them). Commit accepted
notes on the branch so they land in the chunk they explain.

## 2. Snapshot

Only now, with every commit in place:

```sh
base=$(git merge-base HEAD <main branch>)
git branch "$(git branch --show-current)-before-finalize"   # the backup
git log --reverse --format='%h %s%n%(trailers:key=Decision,valueonly,separator=%x2C)' "$base"..HEAD
```

Run `v-kb commits D-NNN` for every decision in `v-kb index`. Keep this
list: it is the only map from decisions to code once trailers are gone.
Never move the backup branch once made.

## 3. Restack

Plan chunks that each build, pass tests and could deploy alone, in an
order where each only adds to the last: schema before the code that uses
it, new paths before old ones are removed. Usually two to five. Show the
plan: chunk title, which commits go in it.

Then do it without an interactive editor, by writing the rebase todo
yourself:

```sh
todo="$(git rev-parse --git-dir)/v-todo"
cat > "$todo" <<'EOF'
pick a1b2c3d Add audit DB schema
fixup 9d8e7f6 Fix migration name
pick 4c5d6e7 Add AuditWriter service
...
EOF
GIT_SEQUENCE_EDITOR="cp $todo" GIT_EDITOR=true git rebase -i "$base"
```

Squashing loses trailers: `fixup` keeps only the first message, and after
`squash` only the last paragraph parses as trailers. That's fine here,
because step 4 strips them and step 2 kept the map.

Reword each chunk's message to say what it delivers. Keep one
`Co-Authored-By` line per co-author found in the chunk's commits.

## 4. Strip trailers

```sh
git rebase "$base" --exec 'm="$(git rev-parse --git-dir)/v-msg"; git log -1 --format=%B | grep -v "^Decision: D-[0-9]*$" | git stripspace > "$m" && git commit --amend -q -F "$m"'
```

## 5. Prove it

All of these must hold. If one fails, stop and report; the backup branch
is untouched.

```sh
git diff "<branch>-before-finalize" HEAD --stat     # empty: same final tree
git log "$base"..HEAD --grep '^Decision:' --oneline  # empty: no trailers left
git log --oneline "$base"..HEAD                      # the planned chunks
```

Where the repo has tests, run them on each chunk (`git rebase "$base"
--exec '<test command>'`) and report which pass.

## 6. Record the map

Write the decision-to-chunk map into the project, with the new SHAs, so it
outlives the backup branch:

```sh
v-kb new journal --body "Finalized: D-001, D-002 -> <new sha> <chunk title>; D-004 -> <new sha> <chunk title>"
```

Remove the scratch files (`rm -f "$(git rev-parse --git-dir)"/v-todo
"$(git rev-parse --git-dir)"/v-msg`). Otherwise leave `project/` as it is. Tell the user the backup branch name
and that they can delete it once merged.
