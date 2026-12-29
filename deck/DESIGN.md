# How Deck works

The rules that are easy to break and hard to see in the code. Each module's
docstring covers its own functions. The older design and API reference are in
Git history, before 0.44.

## What it is for

Deck shows work so a person can follow it. You comment on the page. Everything
else, replies and resolving included, happens in the terminal with whichever
agent you use. The page never sends an agent work, and Deck names no agent.

## Shape

- `deck/` is the server and the command, Python's standard library only. The
  command writes files directly, so it works with no server running.
- `deck-ui/` is plain ES modules with no build step. `@pierre/diffs` comes from
  jsDelivr, pinned to one version.
- The server binds every interface and has no login: it runs beside the code,
  on your machine or over SSH. Every `/api` request that isn't a GET must carry
  `X-Deck: 1`, which other sites can't send.

## What is stored where

| What | Where |
| --- | --- |
| Threads | `<worktree>/project/reviews/<key>/threads/T-NNN-slug.md` |
| Copies of threads | `~/.local/share/deck/archive/<worktree>-<hash>/<key>/`, the hash naming the repo |
| Viewed marks | `<git common dir>/deck/viewed.jsonl`, shared by all worktrees, with a copy in the archive |
| Artifacts and the overview | `<worktree>/project/`, no copies |
| Pictures and recordings | `<worktree>/project/materials/media/`, no copies |
| Reasons for commits | Git notes, `refs/notes/deck` |

`<key>` is made from the branch name by `store.branch_key`. During a stopped
rebase or bisect it stays the branch being worked on.

Only what someone decided is stored. Where a comment sits now, whether its code
changed and whose turn it is are worked out on each read. Looking at a page
never writes to a thread.

## Reading Git

- Deck never touches your index, HEAD or branches. `gitx.snapshot` adds your
  edits and new files to a temporary copy of the index.
- Every diff runs with pinned settings, so your Git config can't change what
  is shown or what counts as read.
- Paths go to Git as literals. A file called `[id].js` is not a pattern.

## Comments follow the code

A comment stores its commit, its lines, their text and up to three lines on
each side. `anchor.resolve` looks for it in this order: follow a rename, shift by
the hunks above, try the same place, then look between the stored neighbours.
Otherwise it is not found. A line number alone is never trusted.

`pin.py` then says how it stands against the branch.

| State | Meaning | What happens |
| --- | --- | --- |
| pinned | Its commit is on the branch, its code is the same | Nothing |
| outdated | Its commit is on the branch, its code changed or went | A person or agent decides |
| orphan | Its commit was rewritten, its code is still there | `deck sync` moves it if the code is identical. **Repin** on the page also takes code at least 80% alike |
| lost | Its commit was rewritten, its code is gone | Discard it, or point it at new lines |

- **Nothing resolves by itself.** Unrelated edits move and change lines too.
- A comment on uncommitted lines belongs to no commit, so only its code counts.
- A comment on the old side is found in the merge-base.
- While a rebase, merge or bisect is half done, nothing is moved or discarded.
- A comment whose file is broken still shows, with the reason. None is dropped.

## Viewed follows the change

What you mark is one file's change in one commit, known by its path and Git
patch-id, not by the commit. So a mark survives a rebase and shows in every
view and worktree. When only the lines around a change moved, the changed lines
and the commit's author match it up.

A file in a bigger view is viewed when each change that makes it up is, or when
you marked the whole after any of them was unmarked. The page works this out in
`review.js` from the marks it knows, so it updates without asking the server.

## Writing safely

Every write takes one lock per repo, `<git common dir>/deck.lock`, re-reads the
file, applies one small change and replaces the file whole. Viewed marks are
appended under the same lock, and readers skip a half-written line. Text that
looks like a comment header is escaped, so a body can't forge a comment.

Old files keep loading. Fields that older versions wrote are read and kept, and
never written anew.

## The page

- `state.js` holds what is on screen. `emit` and `on` carry news between
  modules, which is better than one more import between features.
- Modules that only compute (`PURE` in `deck/tests/test_ui.py`) don't touch the
  page and have Node tests.
- Keys are declared in `keys/bindings.js`. Help, tooltips and the bottom bar
  are built from that list. There is no leader key.
- The overview only points: to code, and from what needs attention to a page.
  Pages point to code. Pages belong to the worktree, never to a branch.
- A page is Markdown, mixed with HTML where it helps. Markdown alone is drawn in
  Deck. As soon as a page has HTML of its own, the whole page is put together as
  text (`media.js`, `compose`) and runs in the sandboxed frame. So `md.js` never
  parses HTML in Deck's own page, where a script could act as you.
- Diagrams, maps, source and traces are elements, one file each in
  `deck-ui/components/`. A page that is only a diagram is a shell around the same
  element with its code inside, so it opens without Deck. In Deck, the current
  code runs instead of the saved copy.
- Comments show the same elements, but in Deck itself (`comment.js`): a frame per
  comment would be slow and couldn't size itself. So `md.js` builds only Deck's own
  elements, from known names and attributes, and all other HTML stays text. The
  elements must never put data into HTML unescaped.
- Artifacts with HTML run in a sandboxed frame. They reach the page only
  through one message channel.
- `components.js` holds the elements pages share. It has no imports, because the
  same text runs in Deck, in a sandboxed page and in an exported file.
- A sandboxed page can't ask Deck for files, so what it shows from `media/` is
  put inside it as `data:` addresses. SVG is left out because it can
  run scripts, and a picture on the web stays a link so reading a page calls no
  other site.
