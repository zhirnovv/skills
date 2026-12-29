# v

Five skills for Claude Code, Codex and pi. In Verse, open Deck with
`/v:deck` in Claude, `$v:deck` in Codex or `/skill:deck` in pi.

In Pi, `/v-test` confirms the plugin loaded. Interactive Pi sends a desktop
notification through terminals that support OSC 777, such as Ghostty, once
all queued work finishes. The preview shows the first sentence of the final
reply (up to 100 characters), so it may appear on your lock screen.
Cancelling a run stays silent.

## Pi prompt keys

Interactive Pi starts in **NORMAL**. The footer shows the mode and any
unfinished chord, such as `g_` or `2d_`. `Esc` cancels a chord or leaves
insert/visual mode. In idle normal mode it goes to Pi as usual.

| Keys | Action |
|---|---|
| `Ctrl+Enter` | In `COMMAND` or `MENTION`, apply the selected suggestion and submit. Otherwise submit the draft as typed. Requires a terminal that distinguishes it from Enter. |
| `Enter` | Submit in normal mode. While typing, fill the highlighted suggestion without submitting, or insert a newline if there’s no menu. |
| `Ctrl+N` / `Ctrl+P`, `↓` / `↑` | Next / previous suggestion while completion is open. `j` and `k` still type letters. |
| `Shift+Enter` | Insert a newline |
| `gs` | With an empty draft, submit all queued messages together as steering. Leading `/` or `!` commands stay in the editor for review. |
| `gq` | Restore queued messages for editing (`Alt+Up`). |
| `gn`, `gr` | Start a new session (`/new`) or open the resume picker (`/resume`) |
| `gN` | Name or rename the current session. Type after `/name ` and press Enter to confirm. |
| `gt`, `gf` | Open Pi's session tree (`/tree`) or fork picker (`/fork`) |
| `gm`, `gM`, `M` | Cycle models forward/backward using Pi's scope, or open the model picker |
| `ge`, `gE` | Cycle through the current model's supported effort levels forward/backward |
| `/`, `@`, `!` | Start typing directly from normal mode. The footer shows `COMMAND` for a leading slash command, `MENTION` for a file reference, or `SHELL` for a leading `!`. |
| `i I a A o O`, `Esc` | Insert, append, open a line, return to normal |
| `Ctrl+U`, `Ctrl+D` | In NORMAL mode, `Ctrl+D` exits Pi when the prompt is empty, even if you’ve scrolled up. With a draft, `Ctrl+U` / `Ctrl+D` scroll the fullscreen chat up / down half a page. |
| `hjkl`, `w b e`, `W B E`, `0 ^ $`, `gg G` | Move within the prompt. Arrow keys retain Pi history navigation. |
| `f F t T`, `; ,` | Find a character and repeat forward or in reverse |
| `d c y`, `p P`, `v V` | Delete, change, yank, paste, select characters or lines. Try `2dw`, `ciw`, `di"`, `yy`, `dd`. |
| `x X r R s S D C Y ~`, `gJ` | Edit characters and lines, join lines with `gJ` |
| `u U .` | Undo, redo, repeat a simple change |

Session commands (`gn`, `gr`, `gN`, `gt`, `gf`) require an empty draft and idle Pi.

### Lists and pickers

Type to filter models, sessions, the session tree and other searchable menus.
`j` and `k` are ordinary letters. Move with `Ctrl+N` / `Ctrl+P` or the arrow keys.
The tree shows its controls and live `/query` in the bottom statusline.

| Keys | Action |
|---|---|
| `Ctrl+N`, `Ctrl+P` | Next / previous row, even while typing a filter |
| `gg`, `G` | First / last row in the tree or a list without a search field |
| `J`, `K` | In the tree, next / previous row |
| `[[`, `]]` | In the tree, jump to the previous / next sibling branch |
| `h`, `l` | In the tree, fold / unfold or jump between branch segments |
| `y` | In the tree, copy the selected message to the clipboard |
| `/` | Start a tree filter with a shortcut letter, e.g. `/hello`. `Esc` returns to navigation with the filter applied. |
| `Enter`, `Esc` | Confirm / cancel using Pi's native behavior |

Prompt input, tree labels and session names still accept literal text.

### Message mode

From normal mode, `K` opens the latest message (`gk` also works), `J` opens
the first, and `[[` or `]]` previews an alternative directly. In Pi's
fullscreen transcript, `▶` marks the selected message and a full-width
highlight follows it across wrapped lines. `MESSAGES 3/12` means the third
of 12 selectable messages on the previewed branch. Tools and thinking stay
visible but don't count. Alternate branches show a text preview
in place of the current branch after the fork. Browsing alone never switches branches.

| Keys | Action |
|---|---|
| `K`, `J` | Previous or next message. `J` past the last returns to the draft. `k`/`j` stay inside the browser. |
| `gg`, `G` | First or last message on the previewed path |
| `[[`, `]]` or `h`, `l` | Cycle alternatives at the nearest fork above or at the selection. `G` previews the end of that branch. |
| `Ctrl+u`, `Ctrl+d` | Scroll the transcript by half a page without changing selection |
| `y` | Copy the message to the clipboard and Vim register, then close. |
| `Enter` | Stay in this session: edit a user prompt or continue after an assistant reply |
| `F` | Fork into a new session: restore the selected user prompt as a draft or copy through the selected assistant reply |
| `Esc` | Return to the draft and previous scroll position without switching |

Yank means copy. In the prompt or transcript, an explicit yank copies text
for `p` / `P` in Pi and `⌘V` in other Mac apps. From a headless verse, Pi
sends the text to Ghostty using OSC 52. Allow clipboard writes if prompted.
Deletes and changes only update the Vim register.

In Pi’s fullscreen transcript, single-click a link to copy its URL instead
of opening it. Pi shows `Link copied`. This leaves the Vim register alone.

Both `Enter` and `F` require an empty draft and idle Pi. Enter navigates
without a branch summary; submit a new prompt to branch. Return to the old
path with `gt`, or to the original session after `F` with `/resume`.
Neither action reverts files. Outside message mode, `F` still finds a
character backwards.

### Testing the Pi editor

`python3 pi/tests/vim-transcript.py --interactive` opens a disposable Pi
session with 12 exchanges and two branches. It uses the local `vim.ts`,
not your installed extensions, settings, credentials or session history.
Try `K`, `gg`, `G`, `[[`, `Esc`: the transcript should scroll to the first
question, back to green, preview blue, then return to green. Press `]]`
and Enter to put the blue prompt in the editor. Exit Pi to discard the session.

- `python3 pi/tests/vim-transcript.py` drives the same checks in a real
  pseudoterminal (macOS/Linux, `pi` on PATH).
- `node --test pi/tests/vim.test.mjs` runs the editor and scroll-view tests
  against a global npm install of Pi.

## Skills

| Skill | What it does |
|-------|--------------|
| `grill` | Stress-test a plan in rounds of independent questions with recommendations. |
| `deck` | Show work in Deck, keep a branch's overview and the project's pages current, record decisions, show proof that a change works and explain why code is the way it is. |
| `review` | Answer Deck threads or leave findings on a branch. |
| `explain` | Explain a system or module, one function or file and what it guarantees, or one input's path to its effect. |
| `blast-radius` | Find downstream breakage and test the key assumption behind a change. |

Ask for comparisons or branch preparation in plain language.
`explain` replaced `overview`, `narrow-down` and `trace` in 0.46.

## Everyday use

Open Deck in any worktree and leave comments where you want to discuss
something. Then ask your agent to go through them with `/v:review`. It answers,
edits the worktree and resolves what it did. It commits only when you ask.

- **The overview** at the top of the branch page is `project/context.json`.
  Opening Deck creates an empty one, and an agent fills it in. It stays small:
  what needs attention can open a page that says more, or the code. Text that is too
  long or a link to code that isn't there is refused with the reason.
- **Reasons for commits** are Git notes in `refs/notes/deck`, shown in the
  timeline. They leave the commit and its hash alone. Normal pushes and clones
  leave them out. To share them, read the whole ref for private content, then
  push `refs/notes/deck`.
- `deck` on its own prints what is known about the branch and what is left to
  do. `deck --help` lists the rest.

## Proof that it works

Ask your agent to **prove it in Deck**. It saves a page with what it saw before
and after: pictures, a recording or a program's output. The overview's
**Proof** link next to an addition opens it.

- Two pictures become one: drag across it to go from before to after, or press
  Space to flip. **Side by side** and **Full size** are above it.
- Recordings play in the page.
- Output from before and after sits side by side, with the lines that differ marked.

The files are in `project/materials/media/`: png, jpg, gif, webp, webm or mp4,
up to 32 MiB each. `deck carry` and both exports take them along. Pictures from
the web stay links, so opening a page never calls another site.

## The project brief

The brief is up to five short artifacts in `project/materials/`. Reading them
should tell you where the project stands after a month away.

| Page | Holds |
| --- | --- |
| `overview.md` | What it is, why it exists, current status |
| `try-it.md` | Shortest path to experiencing it |
| `design.md` | Essential architecture and settled decisions |
| `open-questions.md` | Decisions that need you |
| `limitations.md` | Known gaps, risks and blockers |

Ask for one with "start a Deck brief". After that, say "update Deck" at any
time. The agent checks the pages against the code, fixes or removes stale
claims, merges duplicates and archives what is finished. Specs, contracts,
demos and the architecture diagram are separate pages the brief links to.

A Claude Code hook ([hooks/deck-brief.sh](hooks/deck-brief.sh)) runs when a
session starts. If the worktree has an overview or a brief, it asks the agent to update it
after substantial work without being told. It prints nothing elsewhere. Codex
and pi don't run the hook, so ask them to update Deck.

### Merging and removing worktrees

Git ignores these files, so a merge doesn't bring them. `deck carry` does.

```sh
deck carry ~/work/main      # in a new worktree: start with a copy
deck carry ~/work/topic     # in the target: bring the branch's pages over
```

It copies new pages, adds them to the guide and lists pages that differ or
that one side archived. It never overwrites, so the agent combines those.
Deck keeps no other copy, so carry pages before you remove a worktree.

### Sharing what you learned

`project/` is your own workbench and Git ignores it. `knowledge/` holds short
notes, one fact each, that everyone gets with the repo. When you ask to
share something from your brief, the agent writes or widens a note there and
leaves a link in the page, such as `[why](../../knowledge/NAME.md)`. Deck opens linked
Markdown files from the repo in the same reader. **Knowledge**, below the
artifact list, shows every note and marks those this branch adds or edits.

## Artifacts

Artifacts are the pages in `project/materials/`: Markdown, mixed with HTML and
components such as `<deck-compare>` and `<deck-output>`
([components.js](deck-ui/components.js)) wherever that says it better. **Artifacts**,
next to the branch, opens them. Git ignores them and they go with their worktree.

- **Inbox** holds what is new or changed since you marked it **Done**. **All**
  holds everything. The marks stay in your browser.
- **Start guide** reads the pages in the order an agent or you gave them, kept
  in `project/materials/.order`.
- **Answer** on an open question saves the decision in its file.
- **Archive** puts a page aside, and **Restore** under **Archived** brings it back.
- **Export HTML** saves one page that works offline. **Export all** makes a ZIP
  of them.
- Pages link to each other by filename. **Links** shows both directions. They
  link to code by name, such as `../../src/queue.js#createQueue`, and back
  returns to where you were reading.

| Key | In the reader |
| --- | --- |
| `J` / `K` | Next or previous page |
| `E` | Done, or back to Inbox |
| `/` | Find a page |
| `F` | Focus mode |
| `c` | Copy the link |
| `A`, `C`, `~` | Back to the code, to the commits, home |
| Arrows, Enter | Move around a diagram or map |

Ask for a page in plain words. These are the kinds an agent can start from.
Each prints an example with `deck artifact KIND`.

| Kind | Use it for |
| --- | --- |
| `md` | Anything. Markdown, with HTML and components mixed in |
| `diagram` | Sketch the system, or step into a C4 view |
| `map` | Explore dependencies and callers |
| `source` | Explain code beside its lines |
| `trace` | Follow a request, or compare two paths |
| `proof` | Show that a change works |
| `question` | Track an open question and its answer |
| `rationale` | Look at a choice again with current evidence |

The diagram, map, source and trace also go inside any page, between paragraphs, as
`<deck-diagram>` and so on. Review threads can show them too, along with pictures,
recordings and links to code.

To add a kind, put an example in `deck/starters/` and an entry in
`deck/templates.py`. A new element is one file in `deck-ui/components/`. Files over 4 MiB, dotfiles, links, nested
and tracked files are left out.

## From the branch to one file

Deck has three levels. The line above the code says where you are, and each
part of it takes you back up. When you jumped there, it starts with where you
came from and what you clicked, such as **Overview · Safer retries**. That
takes you back to the same spot. Escape does too, or goes up one level.

1. **The branch** opens with its overview: a summary, what is **Next up**, what
   **Needs your attention**, and what was **Added**, which unfolds into what each part relies
   on. Every item links to its code by name, so links survive edits. Deck says
   when commits are newer than the overview. Below it, the
   **Timeline** lists **All changes** first, then uncommitted work and each
   commit with its reason. Search by subject, author, hash or changed path, or keep only
   **Unread**. Shift-click a second commit to see the combined change.
   `deck open --structure` links to all changes, `--commit SHA` to one commit
   and `--code src/a.js#name` to a place in the code.
2. **A change** shows its reason and the files it touches. **Discuss commit**
   and **Discuss range** open threads on those exact commits. **Stamp** (`S`)
   marks the whole commit read without opening its files; `u` undoes it. Pick a file, or
   **Read all** for every diff on one page.
3. **The code** has the files on the left. Pick a file to read it alone, a
   folder for its diffs together, or **All files**. A file shows its **Diff**,
   where you comment, next to **Outline** and **Source**. Your choice of tab
   stays as you move through files.

The arrows step to the next commit without leaving the code, and stay on the
same file when that commit changes it too. Marking a file viewed opens the next one.

In a change, **View** can also list **Nearby** files, **Every file** of that
version, or only the **Moves**, old path to new. Unchanged files show their
source. Large changes start folded.

The keys follow vim and work the same on every level: `j/k`, `gg`, `G`,
`Ctrl-d`, `Ctrl-u` and counts such as `5j` move, Enter opens and `/` searches.

| Key | What it does |
|---|---|
| `h` / `l` | Back to the page you came from, and forward again. In a list they fold and unfold first, and `l` opens |
| `-` | Up a level |
| `za` | Fold or unfold, in the overview and the list of files |
| `{` / `}` | Previous or next part of the branch page, folder, or hunk |
| `gt` / `gT` | Next or previous tab: Diff, Outline, Source |
| `40G` | Line 40 of the file |
| `~` | Home: the top of the branch page |
| `A`, `C` | Artifacts, the commits |
| `e`, `t` | Show or hide the files, the threads |
| `b`, `B` | Pick a worktree, or the branch to compare with |
| `W`, `H` | Compare all the work, or only what is committed |
| `D`, `R` | Unified or split diff, refresh |

`a` reads every file, `]f` goes to the next one, and `ss` switches between the
list of files and the code. `?` lists every key. Artifacts have the same
scroll keys and `h`, but there `j/k` go to the next page. Source covers text up to 1 MiB.
Outlines use simple declaration patterns.

Press `c` on a line, file, folder or commit to comment there. A comment on code
that later moves or changes follows it, or says it is outdated.

To describe folders in the list of files, save `structure.md` in
`project/materials/` with lines like this. Folder names end in a slash.

```md
- `relay/` — Checkout stores events for a separate worker to deliver.
```

## Upgrading from `vr`

`deck` was called `vr` until 0.26. The old command and `VR_*` settings still
work for now. On first use Deck moves its saved data to the new names and
leaves links at the old ones, so an older installed copy shares the same
comments, viewed marks and archive. Notes in `refs/notes/vr` are copied into
`refs/notes/deck`, and the old ref stays.

## Running it

Deck needs Python 3 and Git. The page loads `@pierre/diffs` from jsDelivr.

- It compares with the default branch of `origin`, or of the first remote, else
  `main` or `master`. `DECK_BASE`, `--base` or the page's Base box change that.
- It listens on port 4800 (`DECK_PORT`) and has no login. Anyone who can reach
  it can read the code, comments and pages, and can comment. Use
  `deck open --host 127.0.0.1` to keep it to your machine.
- Comments are Markdown files in `project/reviews/`, copied to
  `~/.local/share/deck/archive/` so they survive removing a worktree. The
  server's log is in `~/.local/state/deck/`.

[deck/DESIGN.md](deck/DESIGN.md) has the rules behind it.

## Try a checkout alongside an installed copy

```sh
export PATH="$PWD/bin:$PATH"
demo/seed.sh "$HOME/deck-simple-demo"  # requires a new directory
cd "$HOME/deck-simple-demo"
export DECK_STATE_DIR="$HOME/.local/state/deck-simple" DECK_PORT=4892
deck open
claude-v
```

The launcher uses this checkout for `v` and `deck` and keeps the other Verse
plugins. To use it on your own repo, run `/path/to/v/bin/claude-v` there.

For a large example, expand a fresh demo into a second new folder. It has a
branch of 153 commits, a nine-layer stack and one of over 1,000 commits.

```sh
demo/seed.sh "$HOME/relay-small"
python3 demo/scale.py "$HOME/relay-small" "$HOME/relay-review"
deck open "$HOME/relay-review/rollout"
```

## Install

**Pi without Verse:** Install the checkout as a local package:

```sh
pi install /path/to/v
```

Start pi and run `/v-test` or `/skill:deck`. Pi reads the five skills and
extensions directly from the checkout. To try it once without changing
settings, run `pi -e /path/to/v`. For the `deck` shell command, add
`/path/to/v/bin` to your `PATH`.

**Claude Code without Verse:** Run `claude --plugin-dir /path/to/v`.

**With Verse:** Skip the separate Pi install. On the Mac:

```sh
git clone ssh://git@gitea.corp.edstem.org:39670/vasily/skills.git ~/.verse/plugins/v
```

Include `"v"` in the plugin list in `~/.verse/verse.toml`.

```toml
[agent]
plugins = ["v"]
```

Verse mounts it at `/opt/verse/plugins/v`. With a current base image,
Claude loads the plugin, Codex and pi discover its skills automatically,
and `deck` is on PATH. Use `verse reload NAME PROJECT` to apply a changed list.

## Update

```sh
git -C ~/.verse/plugins/v pull
```

New sessions pick up the changes. In Claude Code you can also run `/reload-plugins`.

## Developing

`CLAUDE.md` describes how skills and Deck are written and tested.
