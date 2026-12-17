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

Use `vr artifact KIND` for an editable example. Replace sample content with
the actual findings. In the target worktree, pipe the result to
`vr artifact KIND NAME` with a short unused filename. The extension is
optional. Add `--commit SHA` only for an exact snapshot. Omit for working
changes. The command handles local ignores and refuses overwrites.

- Interactive map, source and trace take JSON. Keep code and references
  faithful to the snapshot. Deck embeds the data in a standalone page.
- Comparison, contract and rationale take Markdown with a # heading.
  Use outer pipes on tables. Keep evidence near the claim.
- For a custom format, `vr context --init` prepares project/materials/.
  Write a fresh ignored Markdown or self-contained HTML file directly
  there. Use inline styles and scripts without external dependencies.

Return a short finding and the URL from the command. If it returns only
a path, `vr open --artifact FILENAME` can start a server. Respect the
user's exposure settings and use the reachable host. When no server is
appropriate, give the path. If safe storage is unavailable, answer in chat.

Deck shows ignored .md and .html files up to 4 MiB to everyone with access
to the server. Keep private data out. Worktree removal loses these files.
Use v:remember for a durable conclusion.
