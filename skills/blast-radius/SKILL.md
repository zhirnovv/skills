---
name: blast-radius
description: Find what a change breaks elsewhere before it ships, and prove the fact its safety rests on by running code. Use for "blast radius of X", "what could this break", or a diff you don't trust yet. Defaults to the current diff or latest commits; takes any commit, branch, PR or pasted change.
---

# Blast radius

Find what a change breaks somewhere else, before it ships.

Listing the callers is not the job. You can grep those in a second. The job
is the breakage grep won't show you.

## Don't trust your own writeup

A blast-radius writeup that sounds right is worthless. It reads as
convincing whether or not it's true. So don't hand back the writeup. Find
the one or two facts the whole thing depends on and prove them by running
code.

## How sure are you

For each fact the change's safety depends on, get it as far down this list
as is cheap, and say where it stopped.

1. **You said so.** Worthless on its own.
2. **You pointed at the line.** A real file:line, or the library's own
   source.
3. **You showed the bad case can't happen.** You walked the failure step by
   step and it doesn't reach.
4. **You ran it.** A script or test that calls the real code and fails loud
   if you're wrong.
5. **You reproduced it in the running app.**

Step 4 is usually one small script that imports the same library the app
ships and calls the exact function you're worried about.

## Which change

Use what the user names. With nothing named, use the current git diff:
staged, unstaged and untracked files together. If the tree is clean, use
the commits on this branch that aren't on its base (`main`, `master` or the
upstream), or the last commit when there's no base. Say which one you
picked in the first line of the reply.

| User gives | Read it with |
|------------|--------------|
| nothing, dirty tree | `git status`, `git diff HEAD`, and read untracked files |
| nothing, clean tree | `git log --oneline <base>..HEAD`, `git diff <base>...HEAD` |
| commit, range, "last N commits" | `git show <sha>`, `git diff <a>..<b>`, `git log -p -N` |
| branch | `git diff <base>...<branch>` |
| PR number or URL | `gh pr view` / `gh pr diff` if `gh` is installed and authenticated; otherwise ask for the branch or diff |
| file, dir or symbol | its uncommitted and recent changes (`git log -p -- <path>`); if none, treat it as "what breaks if this changes" and ask what change they mean |
| pasted diff or patch | the paste |
| a change not written yet | the description; say every finding is about a plan, not code |

Outside a git repo, take only a paste or a description. Ask if the target
is unclear rather than guessing a wide one.

## Steps

1. **Read the change.** The diff, the symbols it adds, changes and deletes,
   and what it now does differently, including the part the diff doesn't
   spell out. Read the commit messages and PR description for intent.
2. **Find the one fact it's safe because of.** Most changes that look risky
   are safe because of a single fact, like "this call only drops
   already-dead cache entries and does nothing else". Find that fact. If it
   holds, most risky cases are cleared at once. Spend your time here, not
   on a long list of maybes.
3. **Look where grep stops.** Read the source of the library you call, and
   check its pinned version and any local patch. Work out when things run:
   microtasks, unmount and teardown, framework-specific reactivity. Follow
   what a symbol search misses: the JSON an API returns, a DB column, a
   wire format, another language reading the same bytes, a feature flag,
   code three hops downstream.
4. **Be honest about each risk.** Give it a real chance of happening and a
   real cost if it does. Keep the risks you confirmed. List the ones you
   checked and cleared separately. Cite a real file:line. A search that
   finds nothing is still an answer; say what you searched. Never make up a
   caller or an API.
5. **Prove the one fact.** Write a script or test that runs the real code,
   run it, and paste what happened. Put throwaway scripts in a scratch dir,
   not the repo. If you have no way to run code, still write the script,
   hand it back, and mark the fact unproven. Leave the checkout as you
   found it: to run an older commit, `git archive <sha> | tar -x -C
   <scratch dir>`; never stash or switch branches. Run
   Python with `-B`.
6. **For a big or wide change, run it as an arena.** Ask more than one model
   the same question (subagents with different `model` settings) and merge
   the answers. Different models catch different real bugs.

## What to hand back

Use these five headings, in this order.

- **What it does.** What changed, including the part that isn't obvious.
- **The one fact it's safe because of.** State it, then label it
  **Proven (step N)** if you ran it (step 4 or 5) or **Unproven (step N)**
  if you didn't, where N is how far down "How sure are you" it got. Then
  show the proof.
- **Risks.** Each names how it breaks, the file:line, how likely and how
  bad, and how to check. Paste the proof for the ones that matter.
- **Cleared.** What you checked and why it's fine.
- **Before you merge.** The cheapest test or repro that catches the real
  bug, including the script you wrote.

Write it plainly, cite real code, and strip anything private before it goes
anywhere public.
