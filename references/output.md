# Writing for this workspace

Choose the shortest useful format. Keep answers scannable in a terminal with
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

Give each artifact one question it can answer on its own. When a topic
needs several pieces, aim for a screen each. Put them in reading order
by editing `project/materials/.order`, one exact filename per line.
Preserve unrelated entries. Skip the file for standalone findings.

Link directly to a useful sibling with `[why](checkout-budget.md)`.
Diagram nodes, arrows and module files can carry `href` with that filename
and an optional `linkText`. Deck finds backlinks automatically. Link only
where the reader has a reason to follow.

Keep filenames stable when updating a fragment. Edit just that file.
New and edited items return to the reader's Inbox automatically.

For written findings, pipe freeform Markdown to `vr artifact md NAME`.
Use whatever structure makes the point clear. An H1 supplies the title.
Comparison, contract and rationale remain optional labels for Markdown.

For interactive diagrams, module maps, annotated source or traces, use
`vr artifact KIND` (diagram, map, source or trace) for an example JSON
input. Replace the sample with the actual findings and pipe the result
to `vr artifact KIND NAME`. Deck embeds the data in a standalone page.

Save in the target worktree with a short unused filename. The extension
is optional. Add `--commit SHA` only for an exact snapshot. Omit for
working changes. The command handles local ignores and refuses overwrites.

For a custom format, `vr context --init` prepares project/materials/.
Write a fresh ignored Markdown or self-contained HTML file directly
there. Use inline styles and scripts without external dependencies.

Return a short finding and the URL from the command. If it returns only
a path, `vr open --artifact FILENAME` can start a server. Respect the
user's exposure settings and use the reachable host. When no server is
appropriate, give the path. If safe storage is unavailable, answer in chat.

Deck shows ignored .md and .html files up to 4 MiB to everyone with access
to the server. Keep private data out. Worktree removal loses these files.
Use v:remember for a durable conclusion.
