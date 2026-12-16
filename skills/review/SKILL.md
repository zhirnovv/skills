---
name: review
description: Work through the review threads on this branch's vr review page (`vr open`) - answer questions, make requested changes, reply and resolve through the vr CLI - or, with "review", review the branch and leave vr threads. Use for "address the review comments", "go through my vr threads", "answer what I left in vr". Not for a review reported in chat (/code-review) or for what a change breaks (blast-radius).
allowed-tools: Bash(vr *), Bash(git diff *), Bash(git log *), Bash(git show *), Bash(git rev-parse *), Bash(git -C * diff *), Bash(git -C * log *), Bash(git -C * show *), Read, Grep, Glob
---

# Review threads (vr)

Arguments: `$ARGUMENTS`. A word `review` selects **review** mode (else
**address**). Any other argument is the worktree to work on: a path, or a
worktree directory name or branch from the list below.

Open threads in the current worktree (`threads`) and in every worktree of
the repo (`worktrees[]`, each `{wt, key, threads}`), the ones the user
sent from the page flagged `"sent": true`:

!`vr list --open --all-worktrees --json 2>&1 || echo "VR-UNAVAILABLE: vr is not on PATH"`

## Before anything

If the block above says `VR-UNAVAILABLE` or holds an `error`, stop: say
that /v:review needs the `vr` CLI (from the `v` plugin) and a git worktree,
and do nothing else.

Pick the worktree, call it WT:

1. A worktree named in the arguments: that one.
2. Else, if exactly one entry in `worktrees` has threads with `sent: true`,
   that one (the user sent them from the vr page).
3. Else, if the current `wt` has open threads, or the mode is review: the
   current `wt`.
4. Else, if more than one worktree has open threads, list them (key, count,
   sent count) and ask which one; stop until the user answers.

Pass `--wt WT` to **every** `vr` call below and run git commands with
`git -C WT`. When WT is not the current directory, read and edit files under
WT. If WT has no open threads in address mode, say there is nothing open
and stop.

## Rules for both modes

- Write thread changes only through `vr` (`vr reply`, `vr resolve`,
  `vr comment`). Never edit files under `project/reviews/` with Edit or
  Write. Under Claude Code, `vr` records you as `claude` by itself; don't
  pass `--as`.
- Pass bodies on stdin: `vr reply T-003 --body - <<'EOF'` … `EOF`.
- Line numbers are lines of the file on disk (the new side).
- Never commit unless the user asks. The user commits; you sync.

## Keep pins current

Run `vr sync --wt WT` at the start of every request, before any thread;
once after finishing a thread whose code you edited; and when the user
says they committed, amended or rebased (its `@sha` changes then).

- `repinned` (code unchanged, only moved): mention the count, nothing more.
- `outdated` (lines changed after the comment), `orphan` (commit left the
  branch and the code changed; `→ N-M?` is where it nearly is) and `lost`
  (commit and code gone): handle each when you reach it (Address step 1).
  After a mid-chat sync, raise only new lines or changed buckets. An
  outdated line's location is where the code is now (`(was N)` follows).
- `failed`: a file changed while sync ran, or git failed; run it again.
- Never resolve because sync listed a thread. Its `(commit SHA)` or
  `(uncommitted edit)` hint may be someone else's edit: ask, don't assume.
- Exit 1, `held` (rebase, merge, bisect or conflict in progress): say pin
  states are provisional; skip pin handling and `code-change`/`discard`
  resolutions, but still answer and reply.

## Address (default)

Take the `sent` threads first, then the other open ones. For each:

1. `vr show T-NNN --now`. If the last sync listed it `outdated`, `orphan`
   or `lost`, do what you can without its pin (answer a question) and
   save a pin question for the end. Outdated: fixed
   (`vr resolve T-NNN --kind code-change --commit SHA`), still applies
   (`vr repin T-NNN`) or obsolete (`vr discard`)? Orphan `→ N-M?`: still
   applies there (`vr repin T-NNN --lines N-M`)? Else: which lines
   (`--lines`), or discard (`vr discard T-NNN --body -`, with why)?
2. If `intent` is `question`, answer it with `vr reply`, citing `path:line`.
   A question gets an answer, never an edit. Resolve with
   `vr resolve T-NNN --kind answered` only when it is fully answered.
3. If it asks for a change, make the smallest edit that does it. Run the
   repo's scoped checks for what you touched (a skill or command the repo
   provides for that, never a repo-wide build). Then `vr reply` with what you changed
   and the check result, and
   `vr resolve T-NNN --kind code-change --commit worktree` (or the sha if
   the user asked you to commit). Then sync (above).
4. If you disagree, or it needs a decision you can't make, reply with your
   reasons and leave it open. Use `--kind wontfix` only with that
   explanation in the body.

Never resolve a user's change request without a code change or a wontfix
note. Never skip a thread silently: every thread you looked at gets a
reply. End with the sync counts, one line per thread (id, what you did,
resolved or open), then the pin questions, one line each with its options.

## The review cycle

1. The user comments on the vr page (and may Send threads).
2. They chat here; you sync, answer, or edit the worktree. No commits.
3. You reply and resolve through `vr`: a change you made resolves at once
   with `--commit worktree` (the user can reopen it on the page).
4. The user reviews the diff and commits, amends or rebases.
5. Next request: sync first. Unchanged code repins itself; ask only about
   code that changed or vanished, then take up what is still open.

## Review (`review`)

1. Base: `baseRef` from `vr open --json` (the repo's default branch), or
   the one the user names: then `vr open --base REF` and pass
   `--base REF` to every `vr` command. Read
   `git diff --merge-base <base>` and the commits on the branch.
2. Open at most about 10 threads, each on the exact lines it is about:
   `vr comment --path P --lines N-M --body -`. One concern per thread; end
   it with `?` when it is a question.
3. Resolve nothing. Summarise in the terminal: thread ids, one line each,
   and `vr open` to view them.
