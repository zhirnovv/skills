---
name: review
description: Address Deck review comments and questions through vr, or use /v:review review to inspect a branch and leave inline threads. For conversations on the Deck page.
allowed-tools: Bash(vr *), Bash(git diff *), Bash(git log *), Bash(git show *), Read, Grep, Glob
---

# Review in Deck

`$ARGUMENTS` may name a worktree or branch, and optionally `review`.

Run `vr list --open --all-worktrees --json`. Prefer an explicit target, then a unique worktree with sent threads, then the current worktree with relevant work. Ask only if the target remains ambiguous. Work inside that worktree throughout. Honor the requested `--base`. For why questions, check the introducing commit with `git show --notes=vr SHA` and consult relevant local context. Distinguish evidence from inference.

**Address** the sent threads first, then those waiting on you (`vr list --open --mine`). Use `vr sync` and `vr show T-001 --now` to check each request against current code. Follow the latest explicit request. Answer questions without editing. For a requested fix, make the scoped change, run relevant checks and sync again. Leave uncertain locations, disagreements and blocked fixes open with a useful reply. During a held sync, defer pin changes and code resolutions.

Use the CLI for all thread writes. Replace the example ID and choose the matching resolution only after replying.

```sh
vr reply T-001 --body 'What changed or what the code does, with evidence'
vr resolve T-001 --kind answered
vr resolve T-001 --kind code-change --commit worktree
```

**Review** mode inspects the named branch or the current worktree. Get the base from `vr open --json`, inspect the commits with `git log --notes=vr` and the full diff including untracked files. Check existing threads for duplicates. Leave concrete findings with `vr comment --path FILE --lines N-M --body -` on current lines. Leave code unchanged.

Respect the human's Viewed marks. Commit only when asked. If a review settles a consequential tradeoff, use `v:remember`. Summarize results and remaining questions briefly.
