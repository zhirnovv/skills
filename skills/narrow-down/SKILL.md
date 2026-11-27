---
name: narrow-down
description: Look closely at one function, type, file or block - its dependencies both ways, how it works step by step, what it assumes, and why it was written that way. Use for "look at X in detail", "deep dive into", "zoom in on", "walk me through this function closely". Not for a whole module (overview), one input across many hops (trace), or whether to remove something (fence).
---

# Narrow down

Explain one unit of code thoroughly, and briefly. The user wants to work
on it next: give them what an hour of careful reading would, in a page.

Before you start, read `../../references/how-sure.md` and
`../../references/history.md` (relative to this skill's base directory).

## Rules

- **Stay on the unit** and its immediate neighbours. One line for what's
  further out.
- **Read the callees.** Never infer behaviour from a name:
  `validate_length` may validate nothing. Open each callee the unit
  relies on and check what it really does on every path.
- **No hedges.** Each "probably" or "likely" becomes a cited claim or an
  open question.
- **Size to the code.** Leave out any heading with nothing real under it.
  A ten-line helper gets a short answer.

## Steps

1. **Pin the unit.** Exact span `file:start-end` and signature. If the
   name was vague, pick the likeliest unit and say so.
2. **Dependencies both ways.** In: callers, counted (LSP references or
   grep, plus dynamic dispatch: interfaces, registries, routes,
   reflection, templates). Out: calls, state read and written (fields,
   globals, DB, cache, files, network), config and flags, errors and
   panics.
3. **How it works.** Walk the body in chunks by line range: what each
   decides or changes, and the data shape there.
4. **Assumptions.** List what must be true for it to work: input shape,
   called in a transaction, table exists, single writer, caller can
   block. For each, cite the `file:line` that makes it true, or write
   **nothing found**. Those are the sharp edges.
5. **Why it's like this.** For each non-obvious choice (lock, retry,
   odd order, special case, copy, TODO) follow `history.md`: quote the
   reason with its short sha, or label it **guess**.
6. **Check the claim you're least sure of** by running it (the covering
   test, or a scratch script calling the unit with the edge case). Paste
   the result. Can't run it: **Unproven**.

## Terminal format

Claude Code renders Markdown: `###` headings, bullets and tables all
render; spacing is kept only inside fences. Write file references as
plain `path:line` (not in backticks or fences) so the terminal makes them
clickable. Keep lines short; no paragraph over three lines.

Use these headings in order, skipping empty ones:

- **### Unit** — `path:start-end`, the signature in backticks, one line
  on its job.
- **### Depends on** — a small fenced diagram, no language tag:
  ```
  chat/handler.py:on_message ×3 ─┐
  jobs/digest.py:run          ×1 ─┴→ send ─→ is_muted · _validate · render
                                         └→ db INSERT notifications · POST ses
  ```
- **### How it works** — one bullet per chunk: `26-27` then what it does.
- **### Assumptions** — a two-column table: assumption | made true by
  (`path:line`, or **nothing found**).
- **### Why it's like this** — one bullet per choice: the choice, then
  the quote and sha, or **guess**.
- **### Sharp edges** — what will bite whoever changes it.
- **### Open questions**
- **### What I ran** — command, output, **Proven (step N)** or
  **Unproven (step N)**.
- **Next:** at most one line naming `v:trace`, `v:fence`, `v:contract`
  or `v:blast-radius` if one answers an open question.

## Artifact format

Only when the user asks for a page or artifact. Copy `<this skill's base
dir>/artifact.html` to the scratchpad as `<unit>-closeup.html`. Replace
the JSON in `<script id="unit">` and the `<title>` (`<unit> close-up`);
change nothing else, since the page is designed and tested in both themes
and at phone width. Keep the JSON valid and write `<\/` for any `</` in a
string. Publish with the Artifact tool (icon `code`) and give the link.

Fields, omitting any with nothing real in them: `file, start, name,
signature, job, commit`; `callers[] {label,n}`; `out[] {kind,label}`;
`code` (the unit's exact source, starting at line `start`); `flags[]`
(line numbers of sharp edges); `steps[] {from,to,title,text}`;
`assumptions[] {text, by}` (`by: null` renders as nothing found);
`why[] {choice, quote, source}` or `{choice, guess}`; `edges[]` (may use
`<code>` around identifiers); `open[]`; `ran {claim, cmd, output,
verdict: proven|unproven, step}`; `next`.
