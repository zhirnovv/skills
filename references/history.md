# Finding why lines exist

The recipe for getting from a line of code to the commit, PR or issue
that explains it. `fence` and `narrow-down` both use it.

1. **The commit that introduced it.**
   - A range: `git log -L<start>,<end>:<file> --format='%h %ad %s' --date=short`
     shows every commit that changed those lines, newest first.
   - One line: `git blame -w -C -C -L<n>,<n> <file>`.
   - A snippet that moved: `git log -S'<snippet>' --oneline` (or `-G<regex>`),
     with `--follow -- <file>` across renames.
2. **Go past noise.** If blame lands on a reformat, move or bulk rename,
   rerun on the parent: `git blame -w -C -C <sha>^ -- <file>`.
3. **Read the record.** `git show --notes=vr <sha>` includes the message, diff and any local VR note. Then
   the commits just before and after it, and any PR or issue it names
   (use `gh` or the forge's CLI if it's available and authenticated;
   otherwise say which links you couldn't open). Tests added in the same
   commit, especially ones named after a bug, are often the clearest
   reason.
4. **Quote, don't paraphrase.** Give the reason in the record's own words
   with the short sha. If the record is silent, say "the record doesn't
   say" and what you read, and label your own explanation a guess.
