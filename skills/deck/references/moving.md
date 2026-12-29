# Moving work

## Merging and removing worktrees

Git ignores artifacts, so carry them. `deck carry SOURCE_WORKTREE` copies into
the current worktree, pictures and recordings included, and never overwrites.

- **New worktree**: carry from the main worktree before editing pages.
- **Merged or about to be removed**: before `git worktree remove`, carry from
  the branch into the worktree its work lands in. Combine each page listed as
  different so it matches the merged code. Archive what no longer applies.
  The overview stays behind. Move a decision or risk that outlives the branch
  into the brief.
- **Already removed**: its pages are gone with it. Say so.

## Rewriting commits

Only when the user approved it. Keep the final files identical.

1. Start clean. Save a backup branch.
2. Rewrite. Reasons stay out of commit messages. Keep unrelated trailers.
3. `deck note --carry BACKUP` moves each reason to the commit that makes the
   same change, and lists those left over from squashed or edited commits.
   Give the ones that still matter to their new commit, in one sentence.
4. Check that `git diff BACKUP` is empty and run the tests. Report the backup
   and any reason you dropped.
