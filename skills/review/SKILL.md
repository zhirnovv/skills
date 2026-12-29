---
name: review
description: Answer or fix Deck review threads, or leave inline findings on a branch in Deck.
allowed-tools: Bash(deck *), Bash(git diff *), Bash(git log *), Bash(git show *), Read, Grep, Glob
---

# Review in Deck

`$ARGUMENTS` may name a worktree or branch, and optionally `review`. Run
`deck list --open --all-worktrees --json`. Prefer the named target, then the
current worktree, then the only one with open threads. Ask only if that leaves
a choice. Stay in that worktree and honor a requested `--base`.

Write threads only with `deck`; `deck VERB --help` has the options.

## Address threads

1. `deck sync`, then `deck list --open --mine` for the threads waiting on you.
2. `deck show T-001 --now` checks one against the current code. Follow the
   latest explicit request.
3. A question gets an answer and no edit. For why, read `deck note SHA` of the
   introducing commit and separate evidence from inference. A requested fix
   gets the scoped change, the relevant checks and another sync.
4. Reply, then resolve with the kind that matches:

```sh
deck reply T-001 --body 'What changed or what the code does, with evidence'
deck resolve T-001 --kind answered
deck resolve T-001 --kind code-change --commit worktree
```

When a picture says it better, a comment can show one. Keep it to one, after the
answer in words:

- Before and after, or a recording: pass `--media before.png after.png` and write
  `<deck-compare before="media/before.png" after="media/after.png"></deck-compare>`
  or `![What it shows](media/clip.webm)`.
- How parts connect, or what one input goes through:
  `<deck-diagram><script type="application/json">{…}</script></deck-diagram>`, or
  `deck-trace`, `deck-source`, `deck-map`. `deck artifact diagram` prints the data.
- Code elsewhere: `[createQueue](src/queue.js#createQueue)`.

Other HTML shows as text.

Leave uncertain locations, disagreements and blocked fixes open with a useful
reply. While `deck sync` is held, change no pins and resolve no code threads.

A thread on a commit or range is about those saved commits, in order: is each
step coherent and testable on its own? One on a file or folder is about its
responsibility and nearby alternatives.

## Leave findings

Get the base from `deck open --json`. Read `git log --notes=deck` and the full
diff, untracked files included. Skip what a thread already says. Leave each
concrete finding on current lines with
`deck comment --path FILE --lines N-M --body -`, or on a commit with
`--commit SHA`, or on a whole file or folder with `--scope`. Change no code.

Respect the human's Viewed marks. Commit only when asked. If a review settles
a consequential tradeoff, use `v:deck`. End with a short summary of results
and what is still open.
