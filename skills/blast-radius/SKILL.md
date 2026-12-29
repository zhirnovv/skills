---
name: blast-radius
description: Find what a change could break downstream and test the assumption that makes it safe.
---

# Blast radius

Name the change. Default to all working changes, including untracked files,
then the branch diff or latest commit if clean. For a proposal, label predictions.

Find the assumption that matters most to a downstream consumer. Look beyond
direct callers to persisted data, wire formats, timing or library behavior.
Try to falsify it with the smallest runnable test against the real code.
Use scratch space and leave the checkout intact.

Lead with who breaks and how, or what you ruled out. Cite the relevant
lines and show the decisive test and result. If you couldn't run it, give
the check and say what remains unverified. To keep the test's output for
review, save it as a proof with `v:deck`.
