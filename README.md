# v

Vasily's personal skills, as a Claude Code plugin. Its skills load as
`v:<skill>`.

## Skills

| Skill | What it does |
|-------|--------------|
| `blast-radius` | Finds what a change breaks somewhere else (current diff or latest commits by default) and proves the one fact its safety rests on by running code. |
| `grill` | Interviews you in rounds about a plan, decision or idea, with a recommended answer per question, until nothing is left assumed. |
| `deck` | Open Deck and create, link or order worktree artifacts. |
| `overview` | Simple architecture diagrams, C4 walkthroughs and module maps. |
| `narrow-down` | Annotated source with dependencies, assumptions and sharp edges. |
| `trace` | One input through the code to its observable effects. |
| `contract` | Explain what callers can rely on and where assumptions can fail. |
| `research` | Compare local precedents or external prior art and recommend an approach. |
| `fence` | Explain a historical constraint and whether it still applies. |
| `remember` | Keeps important project constraints, explains a change of direction or saves an exceptional repo lesson. |
| `review` | Answers and fixes Deck threads. Use `/v:review review` to leave findings on the branch. |
| `finalize` | Checks a branch for merge. On request, restacks it and verifies the final tree and rationale. |

## Everyday use in Deck

Start working in any worktree. Review commits with `vr open` and leave a
comment where you want to discuss something. Run `/v:review` to follow up.
The desktop opens with navigation and code. On phones the diff comes first.
Use **Threads** to see conversations, **Context** for a quick read, and
**View** to change the base or switch between unified and split diffs.
Use **All code** for the full branch diff including local edits. **Viewed**
tracks the changes you read. Context has no effect on review state.

The agent decides when something is worth keeping. Each tool works alone.

- **Context** shows the current worktree's optional `project/CONTEXT.md`.
  Keep the goal, constraints and open questions that affect the next change.
  `vr context` reads it. `vr context --init` creates it if missing and
  locally ignores it and `project/materials/` through Git's `info/exclude`.
  Rules apply across linked worktrees. The files stay in the worktree
  where you wrote them and disappear when you remove it.
- The note icon marks a commit with a Git note. Select it and open **Why?**
  to read what motivated the change. **Message** shows the commit body
  when present. Adding a note leaves the message and hash intact.
- **Knowledge** lives in ordinary versioned `knowledge/*.md` files. Reserve
  it for concise, proven lessons that apply across projects in this repo.

```sh
git notes --ref=vr add -m 'Replay exceeded 50 ms, so reporting can now lag.' HEAD
git show --notes=vr HEAD
git log --notes=vr -- orders.py
```

Notes live in `refs/notes/vr`, shared by worktrees of the same clone.
Normal branch pushes and clones omit them. If you choose to share them,
review the **whole ref** for private content, then push it explicitly with
`git push origin refs/notes/vr`. A fresh clone can fetch it with
`git fetch origin refs/notes/vr:refs/notes/vr`. Rewrites can leave notes
on the old commits. Check the reason still applies before copying a note
with `git notes --ref=vr copy OLD NEW`. Deck makes no automatic guesses.

Existing numbered notes remain available as source material. Leave them
in place. There is no migration step. Use any research skill independently.

## Artifacts in Deck

Choose **Context → Artifacts** to open a worktree's maps, annotated source
and reports. **Copy link** reopens the document in this worktree.
**Back to diff** returns to your review. Quick answers stay in chat.
Use `$v:deck` in Codex or `/v:deck` in Claude Code to open Deck or build a
walkthrough. The presentation skills share [one output guide](references/output.md)
and use [v:deck](skills/deck/SKILL.md) to save substantial work locally by default.

### Inbox and reading order

Keep each fragment useful on its own. **Done** moves the current version
out of Inbox and advances to the next item. **All** retains every file,
including finished ones. **Reopen** puts an item back in Inbox. Marks
stay in this browser for this worktree. The reader checks for changes
every ten seconds while visible. An updated file returns to Inbox.

To arrange a walkthrough, edit `project/materials/.order` as plain text.
List one filename per line in the order you want.

```text
architecture.html
checkout-budget.md
delivery-map.html
```

Reordering leaves links and Inbox marks intact. The first occurrence
wins. Missing names are harmless. Files outside the list follow in
newest-first order. Removing a line only changes the reading order.
Removing the actual local file discards the fragment.

| Key | In the reader |
| --- | --- |
| J / K | Next / previous item in the filtered list |
| E | Done or reopen |
| / | Find an artifact by title, filename or kind |
| F | Toggle focus mode |
| ↑ / ↓ | Select a diagram element or module neighbor |
| Enter | Explore the selection or reveal available source |
| ← / → | Move between levels or through module map history |
| Esc | Step back or exit the reader |

### Following a decision

Write `[delivery map](delivery-map.html)` in a Markdown artifact. On a
diagram node, arrow or module map entry, add `"href": "checkout-budget.md"`
and optionally `"linkText": "Why reporting moved out of checkout"`.
Use a filename in the same worktree’s materials folder. Encode spaces
as `%20` and literal number signs as `%23`.

**Links** in the footer shows destinations and **Referenced by**. Notes
also show backlinks below the text. Deck derives them from the files on
each refresh, including items marked Done. Removing a target removes its
backlinks. Use browser Back or Esc to return from a link. J and K still
step through the reading order.

### Starter kinds

| Kind | Skill | Input | Use it for |
| --- | --- | --- | --- |
| `md` | any | Markdown | Write freely about the project or its decisions |
| `diagram` | overview | JSON | Sketch the system or drill into a C4 view |
| `map` | overview | JSON | Explore dependencies and callers |
| `source` | narrow-down | JSON | Match explanations with source lines |
| `trace` | trace | JSON | Walk a request or compare execution paths |
| `comparison` | research | Markdown | Weigh options and recommend one |
| `contract` | contract | Markdown | Separate guarantees from assumptions |
| `rationale` | fence | Markdown | Revisit a choice in light of current evidence |

Ask the agent for the result in natural language. To try the templates directly,
run `vr artifact` to list them. For example, run these commands from a worktree.

```sh
printf '# Delivery findings\n\nCheckout saves an event with each order.\n' | vr artifact md findings
vr artifact diagram > /tmp/delivery.json
# Edit the example to describe this system.
vr artifact diagram delivery < /tmp/delivery.json
vr open --artifact delivery.html
```

For prose, `md` accepts any nonempty Markdown. The named Markdown
starters are optional. A simple diagram can be this small.

```json
{"title":"Order storage","columns":[[{"id":"Checkout"}],[{"id":"SQLite"}]],
 "links":[{"from":"Checkout","to":"SQLite","label":"Writes order"}]}
```

Each column is a stack of boxes. Keep connected boxes in neighboring
columns for arrows. Crowded or distant connections appear in a list.
Use `label`, `type`, `description` or `external` for context. Select a box or
relationship to see its optional `why`, `ref` and expandable `code`.
For a C4 walkthrough, put a child diagram in a box’s `inside` field and
name each `level`. IDs and links are local to each view.

In a module map, select a caller or dependency to center it. **Files**
searches paths and symbols, including files with no connections. A part
can include `why`, `ref` and `code` with an optional first line `start`.
Select the center file to see its source when available.

The save command prepares local storage, adds the extension and refuses
overwrites. With a matching Deck server running it returns a direct link.
Otherwise it prints the local path. Use `--commit HEAD` only if the content
describes the committed version. The server never needs the input JSON.

For a custom kind, run `vr context --init` and write a fresh Markdown or
HTML document directly in `project/materials/`. To reuse a shape across
projects, put an example in the relevant skill's `artifact.md` or
`artifact.html` and add a template entry to `vr/templates.py`.

Deck lists ignored Markdown and HTML files directly inside
`project/materials/` in reading order. An H1 or HTML title overrides the filename. A first
line like `<!-- vr-commit: c0e2566 -->` optionally labels a snapshot.
No database or registration is needed. Reopen the menu to pick up edits.
Use self-contained HTML with inline CSS and scripts. Interactive pages
run in sandboxed frames. Markdown supports fenced diagrams and simple
pipe tables with outer pipes.

Anyone who can reach the server can read these documents. Keep private
material out of this folder. Nested files, dotfiles, tracked files, links
and files over 4 MiB are excluded. Removing a worktree removes its local
documents. Copy anything worth keeping before removal.

## Branch review with `vr`

`vr` opens Deck for a branch review. The page shows the diff
of a worktree against its merge-base with the repo's default branch
(the HEAD of `origin`, or of the first remote; else `main`/`master`;
any other base per view: `vr open --base REF`, `?base=` in the URL, or
the page's Base box; `VR_BASE` changes the default; uncommitted and
untracked edits included), reviewed commit by commit from a commit graph
(only the files still to read show: an inbox), and threads on line ranges
that you and Claude both write and resolve. `bin/vr` is on PATH wherever
the plugin loads; it needs Python 3, standard library only. The page loads
`@pierre/diffs` from jsDelivr.

```sh
vr open [--base REF]  # start the server (port 4800, VR_PORT) and print the localhost URL for this worktree
vr status | vr stop
vr list --open        # threads in the terminal; also show, comment, reply, resolve, reopen, repin, sync, discard, check, restore
```

- **Threads** are Markdown files in `<worktree>/project/reviews/<branch>/threads/`
  (Deck locally excludes `/project/reviews/` on first write), mirrored to
  `~/.local/share/vr/archive/` so they
  survive `git worktree remove` (`vr restore <key>`). Server pid and log:
  `~/.local/state/vr/`.
- **Pins.** A thread remembers the commit it was written on. If that commit
  leaves the branch (rebase, amend) the thread is an *orphan*, and if its
  lines changed since, it's *outdated*. If both the commit and the code
  are gone, it's *lost*. **Repin N** in the thread panel repins orphans
  whose code is unchanged or nearly; `vr sync` (run by `/v:review`)
  repins the unchanged ones by itself and lists the rest. Resolving stays
  your call.
- **The chat cycle.** Leave comments on the page, then chat with Claude
  (`/v:review`): it answers, edits the worktree (never commits unless
  asked), replies and resolves through `vr`, and keeps pins current after
  your commits.
- **`/v:review`** in a terminal session works through the open threads
  (sent ones first) and replies through `vr`; `/v:review review` reviews
  the branch and leaves threads. `vr/DESIGN.md` has the design,
  `vr/CONTRACT.md` the module APIs.

## Agents

| Agent | What it does |
|-------|--------------|
| `fact-check` | Re-checks every claim in a research note from its sources, with none of the writer's context, and returns a verdict per claim. |

## Try a checkout alongside an installed copy

```sh
export PATH="$PWD/bin:$PATH"
demo/seed.sh "$HOME/vr-simple-demo"  # requires a new directory
cd "$HOME/vr-simple-demo"
export VR_STATE_DIR="$HOME/.local/state/vr-simple" VR_PORT=4892
vr open
claude-v
```

The launcher uses this checkout for `v` and `vr` and keeps the other Verse
plugins. To use the launcher on your own repo, run `/path/to/v/bin/claude-v`
from that worktree. The server exposes review data, artifacts, context and notes
to anyone who can reach it. Use a trusted environment or bind to loopback
with `vr open --host 127.0.0.1` when starting a local server.

### Large review demo

To expand a fresh Relay demo, run this from the plugin checkout. The second
path must be new. The script adds real local Git branches, tags, notes,
linked worktrees and review data. It leaves the first checkout in place.

```sh
export PATH="$PWD/bin:$PATH"
export VR_STATE_DIR="$HOME/.local/state/relay-demo" VR_PORT=4892
demo/seed.sh "$HOME/relay-small"
python3 demo/scale.py "$HOME/relay-small" "$HOME/relay-review"
vr open "$HOME/relay-review/rollout"
```

Use a new directory for each run. The fixture uses synthetic measurements
and dates. The project and its tests run offline with Python 3.11 or newer.

- **rollout** opens partway through 153 commits. Explore **Why?**, **Context**,
  **Artifacts**, the thread filters and **All code**. Several review pins are deliberately
  outdated and a reviewed local file changed again.
- **recovery** with **View → Base** set to `relay/04-delivery` isolates five
  commits in the nine-layer stack. Compare with `main` to include earlier
  layers. Use `git branch -vv` to see each layer's upstream.
- **soak** has over 1,000 commits. The three regional replay agents each
  recorded a sample every 30 minutes for a week. The graph lists the
  newest 1,000 commits and reports how many older ones are hidden.

## Install

It's a plain Claude Code plugin: load it with `claude --plugin-dir <clone>`,
or through any setup that adds plugin dirs. With verse, on the Mac:

```sh
git clone ssh://git@gitea.corp.edstem.org:39670/vasily/skills.git ~/.verse/plugins/v
```

verse mounts it at `/opt/verse/plugins/v` and loads it in every verse
container started after that.

## Update

```sh
git -C ~/.verse/plugins/v pull
```

New sessions pick up the changes; run `/reload-plugins` in a running one.

## Developing

Skills are written and tested in the `skills` verse; `CLAUDE.md` describes
the workflow.
