---
name: fence
description: Find out from git history, PRs and issues why code is the way it is, and whether that reason still holds, before you change or remove it. Use for "why does this", "why is it done this way", "can I remove this", "is this still needed", "what's this workaround for". Not for what the code does (trace) or what it guarantees (contract).
---

# Fence

Before removing a fence, find out why it was built, and whether the
reason is still there.

The record and your guess look the same in a writeup. Keep them apart:
quote what the history says, and label everything else a guess.

Before you start, read `../../references/how-sure.md` and
`../../references/project.md` (relative to this skill's base directory)
and follow them.

## Steps

1. **Pin the fence.** The exact lines, config or behaviour in question.
2. **Find when it appeared.** `git blame -w -C -C` on the lines, then
   `git log -S'<snippet>'` or `-G` to find the commit that introduced it,
   following renames (`--follow`). If blame lands on a reformat or move,
   go past it (`<sha>^`).
3. **Read the record.** The introducing commit in full (message and
   diff), the commits around it, and any PR or issue it links. Use `gh`
   or the forge's CLI when it's available and authenticated; otherwise
   say which links you couldn't open. Tests added in the same commit,
   especially ones named after a bug, are often the clearest reason.
4. **Check the reason still holds.** Test the reason, not the fence:
   - **Check its conditions directly.** A dependency bug: compare the
     pinned version with the one that fixed it. A caller, platform or
     flag: is it still there?
   - **When it takes a run,** write a scratch script that imports the
     real code, disables the fence at runtime (mock, patch or override),
     and runs the test that came with it.
   - **When neither works,** hand back the exact change and test command
     for the user to run, and mark the fact unproven.

   Never edit, stash, branch or copy the user's repo to do this.

## What to hand back

Use these headings, in this order.

- **The fence.** What it is, file:line.
- **Why it was built.** Quoted from the record, with sha, PR or issue.
  Or "the record doesn't say", with what you read.
- **Does the reason still hold.** Yes, no, or partly, labelled
  **Proven (step N)** or **Unproven (step N)**, with the proof.
- **Guesses.** Anything not in the record, labelled as such.
- **If you remove it.** What to watch, and the test that would catch a
  regression.
