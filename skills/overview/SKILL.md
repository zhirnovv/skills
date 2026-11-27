---
name: overview
description: Draw a one-screen diagram of a module, package or directory - its parts, who calls in, what it uses, what's unused and risky. Use for "overview of X", "map this module", "birdseye view", "what's in this package", "orient me in X". Not for one function in depth (narrow-down) or one input's path (trace).
---

# Overview

A map, not an essay. The user wants to see what a module is made of, who
leans on it and what it leans on, in one glance.

## Rules

- **One screen.** At most ~45 lines and 100 columns, diagram included.
  To fit, sort parts by inbound count and drop or group from the bottom
  ("+4 small helpers"). Never add a second screen; offer a map of one part.
- **The diagram is the answer.** Prose is the four lines under "Hand
  back". Labels are six words or fewer.
- **Counts are measured.** Each comes from a command you ran, and the key
  says which. Never invent a part, caller or dependency.
- **`✗` is earned.** Mark something unused only after a second search for
  dynamic use: string keys, registries, routes, reflection, templates,
  config, other languages. No static callers but a string hit is `✗?`.

## Steps

1. **Bound it.** Resolve the target to paths and its public surface.
2. **Get the facts.** From inside the repo run
   `python3 <this skill's base dir>/scripts/overview-facts <paths>`. It
   prints parts (lines, 6-month commits), public symbols with outside
   callers, string hits and top caller files, and how each was counted.
   No Python: get the same with `git ls-files`, `wc -l`, `git log
   --since=6.months --name-only` and `git grep -w`.
3. **Sharpen the counts.** The script greps text: Go names are matched
   by package qualifier, but Python and JS names are bare words that
   overcount, and Go methods show `-` (not counted, never zero). Where
   the language's tool or LSP is available, use it for the symbols that
   matter and for every `-`: LSP references, `go list -deps -json`,
   dependency-cruiser or madge for JS/TS. Spot-check a few edges against
   the source. Name the method in the key. Interface methods
   (`MarshalJSON`, `Scan`, `String`, handlers) are called by frameworks:
   never `✗` them.
4. **Roles and uses.** Read each part enough to give it a role from the
   code, not the file name. List what it uses: other internal packages,
   DB tables, queues, caches, HTTP, files, env.
5. **Unused and risk.** Apply the `✗` rule to every zero-caller symbol.
   `★` the parts with the most inbound callers, `↻` the most-committed;
   a part with both is the risk.
6. **Big module (over ~15 files)?** Fan steps 3-4 out to Explore
   subagents, one per sub-package. Each returns only rows of
   `file | lines | role (≤6 words) | in-count + command | uses`, never
   prose. Merge by sorting and laying out.

## Terminal format

Claude Code renders Markdown. Inside a fence, spacing is kept exactly,
so the diagram goes in a fence with no language tag. Use box-drawing
characters and single-width marks only: `★ ↻ ✗ ✗?` (no emoji; they are
two columns wide and break the boxes). Pad columns so numbers align.

```
 called by  chat/handler.go ─12→   ws/hub.go ─4→   jobs/digest.go ─1→
               │                      │                 │
 ┌ notify/ ────┴──────────────────────┴─────────────────┴────────────┐
 │ send.go      420  fan-out to channels    17 in   23 commits  ★ ↻ │
 │ prefs.go     180  per-user mute rules     5 in    4 commits      │
 │ template.go   90  render email bodies     2 in    1 commit       │
 │ legacy.go    210  old SMS path            0 in    0 commits   ✗  │
 │ push.go       40  push channel            0 in    2 commits   ✗? │
 └──────────┬─────────────────────┬──────────────────────┬──────────┘
 uses       ▼ db: notifications   ▼ redis: rate:*         ▼ ses (HTTP)
```
`★` most callers · `↻` most commits · `✗` unused · `✗?` only named in a string · in = LSP refs, commits = 6 months

In the lines under the fence, write any file reference as plain
`path:line` (no backticks) so the terminal makes it clickable.

## Artifact format

Only when the user asks for a page or artifact (or accepts your offer).
Copy `<this skill's base dir>/artifact.html` to the scratchpad as
`<module>-map.html`. Replace the JSON in `<script id="map">` with this
module's data and the `<title>` with `<module> map`; change nothing else,
since the page is already designed and tested in both themes and at phone
width. Keep the JSON valid and write `<\/` for any `</` in a string.
Publish it with the Artifact tool (icon `map`) and give the link.

Fields: `module, repo, commit, method`; `callers[] {id,label,ref}`;
`parts[] {id,file,lines,role,in,churn,marks[],symbols[] {name,ref,in,mark,note},note}`
with marks from `hot churn dead maybe`; `uses[] {id,kind,label,detail,ref}`
(kind: db http cache queue file env pkg); `edges[] {from,to,n}` between
any ids; `summary {does,surprise,risk,next[]}`. Parts with no edges that
are `dead` or `maybe` move to a "No callers" column on their own.

## Hand back

1. The diagram, or the artifact link.
2. Three lines, each ONE sentence under 20 words, no headings or bold:
   `Does:` what the module is for. `Surprise:` the one thing a newcomer
   would miss. `Risk:` the riskiest part and why, with `path:line`.
3. One `Next:` line of at most three moves, each a skill and a target,
   e.g. "narrow-down send.go:fanOut · trace a digest job · blast-radius
   prefs". No findings in it.

Nothing else: no preamble before the diagram, no notes between the key
and `Does:`. The key is one line under 25 words; name the counting method
in three or four words ("in = LSP refs"). This is a map, not a review: if you spot bugs, put the
worst one in `Surprise:` or `Risk:` and leave the rest for a review. If
the map had to cut a lot, offer the artifact in the `Next:` line.
