---
name: finalize
description: Prepare a project branch for merge, check the final diff and preserve important rationale. Restack when requested.
---

# Finish a branch

Find the intended base and inspect the actual branch diff, commits with `git log --notes=vr`, working changes and open review concerns. Check relevant local context if present. Run appropriate checks. Report concrete blockers and outstanding choices. A branch needs no project paperwork.

Keep the existing history unless a rewrite is authorized. For a restack, start clean, save a backup ref and the original tree, group changes by purpose and verify the final tree matches exactly. Preserve meaningful messages and unrelated trailers. Test the rewritten branch. Leave the backup available.

For a non-obvious choice, follow `v:remember`. Check notes on both sides of a rewrite. Carry forward only the reasons that still apply to the mapped commits. A squash may need one concise explanation. Flag uncertain matches. Keep commit messages clean. Do not duplicate note text in the message or add project tracking fields.

Respect the requested scope. Leave merging, publishing and unrelated cleanup to explicit instructions.
