# How sure are you

A writeup that sounds right reads as convincing whether or not it's true.
So for each fact your answer rests on, get it as far down this list as is
cheap, and say where it stopped: **Proven (step 4)**, **Unproven (step 2)**.

1. **You said so.** Worthless on its own.
2. **You pointed at the line.** A real file:line, a commit, or the
   library's own source. Never an invented caller, path or API.
3. **You showed the bad case can't happen.** You walked it step by step
   and it doesn't reach.
4. **You ran it.** A script or test that calls the real code and fails
   loud if you're wrong. Paste the command and what it printed.
5. **You reproduced it in the running app.**

Step 4 is usually one small script or an existing test run with a
breakpoint or a temporary print. Put throwaway scripts in a scratch dir,
never the repo. If you added a temporary log line to the repo to watch a
path, remove it and say you did. If you can't run code here, write the
script anyway, hand it back, and mark the fact unproven.

Leave the checkout as you found it; others may be working in it. To run
an older commit, extract it: `git archive <sha> | tar -x -C <scratch dir>`.
Never `git stash` or switch branches. Run Python with `-B`
(or `PYTHONDONTWRITEBYTECODE=1`) so no `__pycache__` lands in the repo.

A search that finds nothing is still an answer: say what you searched.

When others will build on the writeup (a pitch, a design, a decision),
offer to hand it to the `v:fact-check` agent, which re-checks every claim
with none of your context.
