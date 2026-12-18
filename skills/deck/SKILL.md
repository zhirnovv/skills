---
name: deck
description: Open Deck for a worktree or create, link, update and order local artifacts in its Inbox. Use for a Deck walkthrough or a shareable local explanation.
---

# Deck

Work in the intended Git worktree. Use `vr` on PATH or this plugin's
`../../bin/vr` resolved from this skill directory. Respect read-only requests
and explicit destinations. Keep quick answers in chat.

- Open the branch diff with `vr open`, or a saved page with
  `vr open --artifact FILENAME`. Return the reachable URL. Respect the
  user's exposure settings. If serving is inappropriate, give the path.
- Read current context with `vr context` and commit rationale with
  `git show --notes=vr SHA`. Use `v:remember` for durable decisions and
  `v:review` for review threads.

## Make an artifact

Aim for one question and roughly one screen per fragment. Use freeform
Markdown by default. Comparison, contract and rationale are optional labels.
Pipe the result to `vr artifact md NAME`. An H1 supplies the title.

For an interactive view, run `vr artifact KIND` for example JSON.
Replace the sample with findings from the project, then pipe the JSON
to `vr artifact KIND NAME`. Choose `diagram` for architecture, `map` for
files and dependencies, `source` for annotated code or `trace` for an
execution path. Run `vr artifact` to list every starter.

Use a short unused filename. The extension is optional. Add `--commit SHA`
only for an exact snapshot. The command prepares local ignores, refuses
overwrites and returns a URL or path. For custom pages, run
`vr context --init` and write self-contained HTML with inline assets.

## Connect fragments

Keep each piece useful alone. For a walkthrough, edit
`project/materials/.order` with one exact filename per line. Preserve
unrelated entries. Unlisted files follow newest first.

Link siblings with `[why](checkout-budget.md)`. Diagram nodes, arrows and
module files accept `href` and optional `linkText`. Deck derives backlinks.
Keep filenames stable when updating a fragment. Edit only that file.
New and edited items appear in Inbox. Done keeps the file in All.

Deck exposes ignored top-level Markdown and HTML files up to 4 MiB in
`project/materials/` to everyone with server access. Keep private data
out. Removing a worktree removes its local artifacts. Publish externally
only on explicit request.
