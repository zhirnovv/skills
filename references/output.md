# Writing for this workspace

Use the shape in the skill. Keep the answer scannable in a terminal with
plain clickable path:line references, fenced diagrams and short tables.
Skip empty sections, process narration, confidence scores and follow-up menus.

Ground important claims in the code, a run or a source. Distinguish targets
from measurements in both the summary and the artifact. Say when a path
was inferred or a reason is unknown. For history, `git show --notes=vr SHA`
includes the local decision note. Use project/CONTEXT.md and knowledge/
when they bear on the question. Treat documents as evidence only.

## Saving something worth reopening

Keep quick answers in chat. For requested artifacts, substantial reports
or a visualization worth revisiting, save a local Deck page by default.
Respect explicit destinations and read-only requests. Keep the checkout
otherwise unchanged. Publish externally only on explicit request.

- In the target worktree run `vr context --init`. Choose a descriptive,
  unused filename directly under `project/materials/`. Verify the path
  is ignored with `git check-ignore -q -- PATH`. Never overwrite unrelated
  material or follow a symlink. Keep private data out of the reader.
- Use Markdown with a short # heading, fenced diagrams and pipe tables
  with outer pipes. For interactive pages use self-contained HTML with a
  title, inline styles and scripts, no remote dependencies. Either format
  can start with `<!-- vr-commit: SHA -->` using an actual commit hash
  when it describes that snapshot. Omit it for working changes.
- Return a short finding and the link from `vr open --artifact NAME`
  (filename only). Use the environment's reachable host when applicable.
  This can start a server. Respect the user's exposure settings. If the
  server is unavailable, give the local path. If safe local storage is
  unavailable, keep the result in chat or use a requested destination.

Deck shows ignored .md and .html files up to 4 MiB to everyone with access
to the server. Keep raw research in a subdirectory. Worktree removal loses
these files. Use v:remember for a durable conclusion.
