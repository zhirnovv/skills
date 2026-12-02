# vr design

> **Decisions taken after review (2026-11-30). These override anything below.**
> - D1 Placement: inside the `v` plugin. Package `vr/` at the plugin root, shim `bin/vr`, UI `vr-ui/`, skill `skills/review/` (`/v:review`). Develop in the clone `~/files/v-vr` (branch `vr`); the user pulls it into `~/.verse/plugins/v` on the Mac. At runtime, locate assets relative to the package (`Path(__file__)`), never hard-code `/opt/verse/plugins/v`.
> - D2 No token, no cookie. Bind `0.0.0.0:4800` (`VR_PORT`/`--port`). Keep ONE cheap CSRF guard: every non-GET `/api` request must carry header `X-VR: 1` (a cross-site page can't send it without a CORS preflight, which the server never grants). No Host allowlist needed.
> - D3 Claude may resolve any thread (brief allows it). Shown with a "claude" chip, a "By Claude" filter, one-click reopen.
> - D4 Fix mode edits the worktree and never commits; user verifies and commits. Claude-commits opt-in is out of v1.
> - D5 Storage `<worktree>/project/reviews/<key>/` (gitignored in zen) + archive mirror. Confirmed.
> - D7 No `--max-budget-usd` cap: `claude -p` runs on the claude.ai subscription, so `total_cost_usd` is an API-price estimate, not a charge; usage would happen through the chat anyway. `--max-turns 15` stays.
> - D6 `@pierre/diffs@1.6.4` from jsDelivr (`https://cdn.jsdelivr.net/npm/@pierre/diffs@1.6.4/+esm`). No vendored bundle.
>
> **Milestone 0 results (verified 2026-11-30):**
> - `import { FileDiff, parsePatchFiles } from '.../+esm'` works in Chromium. `parsePatchFiles(patchText)` returns `[{patchMetadata, files:[FileDiffMetadata...]}]`. `new FileDiff({diffStyle:'unified', lineDiffType:'word-alt', enableLineSelection:true, enableGutterUtility:true, renderAnnotation(a){return el}})` then `inst.render({fileDiff, fileContainer, lineAnnotations:[{side:'additions'|'deletions', lineNumber, metadata}]})` renders and the custom annotation element appears. Other methods: `setLineAnnotations`, `setOptions`, `setSelectedLines`, `rerender`, `cleanUp`. Types: https://cdn.jsdelivr.net/npm/@pierre/diffs@1.6.4/dist/components/FileDiff.d.ts and dist/types.d.ts, dist/index.d.ts — read them for exact option/callback names (onLineSelected, onTokenClick, renderGutterUtility, etc.) instead of guessing.
> - Rendering into a plain `<div>` came out UNSTYLED (no colors/layout). The library likely expects its custom element (`DIFFS_TAG_NAME`, exported) as `fileContainer`, or a theme/CSS setup. Fix this first in the UI milestone.
> - `claude -p` v2.1.332: `--output-format stream-json --verbose --include-partial-messages --append-system-prompt-file F --json-schema S --max-turns N --max-budget-usd X --permission-mode dontAsk --allowedTools "..."` all accepted. dontAsk allowed listed Edit. The final `{"type":"result"}` event has `structured_output` (object), `result` (string), `session_id`, `total_cost_usd`, `num_turns`, `permission_denials`, `is_error`, `subtype`. Trivial fix cost ~$0.26 / 4 turns, so default `--max-budget-usd 2`. Run with `CLAUDE_CODE_PLUGIN_DIRS` left as-is (so ed:* skills load) and `< /dev/null`.

## Original design

*Research and design, v1. 2026-11-30. Revised after a fact-check and a design review.*

## 1. TL;DR

- **What to build.** `vr` is a review page for a branch, running inside the verse. It opens at `http://$VERSE_HOSTNAME:4800` and shows the diff of any zen worktree in the layout of GitHub's "Files changed" tab.
  - By default it compares the merge-base with `ed/develop` against the working tree, so uncommitted and untracked edits show up.
  - A commit list lets you look at one commit or a range of commits.
  - You and Claude comment on line ranges. A conversations panel stays on screen and is the main way to move around the review.
  - Either of you can resolve a thread, by hand or after changing the code.
- **Stack.**
  - One Python 3.12 package that uses only the standard library: `vr/`, with a `bin/vr` shim, in the same style as `v-kb`. It is both the server and the CLI.
  - The UI is hand-written vanilla ES modules. It loads `@pierre/diffs@1.6.4`, pinned exactly, from jsDelivr into the Mac browser. A committed vendored bundle is the fallback if external loads are unacceptable (Q6).
  - There is no build step at runtime, no database, no language server and no framework.
  - The server should use about 30 MB of RSS. That figure is an estimate; milestone 8 measures it.
- **Storage.** Each thread is a Markdown file at `<worktree>/project/reviews/<key>/threads/T-NNN-slug.md`.
  - `<key>` is the branch name with `/` turned into `__`, or the worktree directory name when HEAD is detached.
  - Front matter holds the anchor and the status. The comments below it are append-only.
  - `project/` is already git-ignored in zen. `reviews` is added to v-kb's `PROJECT_DIRS` so that `/v:project` does not flag the folder as loose files.
  - Writes take an flock and replace the file atomically. Every write is also mirrored to `~/.local/share/vr/archive/`, so reviews survive `git worktree remove`.
  - Derived state is computed when a thread is read and never stored: where the anchor is now, whether the code changed, and whose turn it is.
- **The Claude loop.**
  - (a) An **Ask Claude** button runs `claude -p` in Answer mode or Fix mode. Output streams into the thread card, and a Stop button is available. A finished run shows its cost and number of turns. The thread keeps the session id for `--resume`.
  - (b) A `/v:review` skill drives the same `vr` CLI from your terminal session. It can work through the open threads, or review the branch and open new threads.
  - Fix mode edits the worktree and never commits. Headless Fix runs no builds or tests, so its result is labeled **unverified**.
  - "Resolve by updating code" works like this: the anchor follows the code, the thread shows **code changed, resolve?**, and someone confirms. Nothing resolves automatically.
- **Deferred.**
  - LSP go-to-definition and find references. The design leaves room for them through `onTokenClick`.
  - A dependency graph.
  - More re-anchoring: detecting moved blocks, plus fuzzy or difflib matching.
  - Snapshot refs that survive a rebase.
  - A mod that wakes the idle terminal session.
  - MCP.
  - Claude committing its fixes.

---

## 2. Prior art

### 2.1 Closest analogs

| Tool | What it is | Steal | Avoid |
|---|---|---|---|
| **crit** ([repo](https://github.com/tomasz-tomczyk/crit), [skill](https://raw.githubusercontent.com/tomasz-tomczyk/crit/HEAD/integrations/claude-code/skills/crit-cli/SKILL.md)) | A Go binary with an embedded web UI. It keeps one review file per branch, stored outside the repo in `~/.local/state/crit/reviews/` (older installs use `~/.crit/reviews/`). | The comment schema (`anchor`, `quote`, `drifted`, `replies`, `resolved`). CLI verbs that let an agent reply. `agent_cmd`, which posts an agent's stdout as a reply; this is our Ask Claude. Exposing it on the network requires an explicit opt-in (`--allow-unauthenticated-network`). | Comments vanished when HEAD moved (issues #1148 and #971, since fixed). Polling `git status` used a lot of CPU on a large repo (#1246). Reviews stored outside the repo. |
| **localpr** ([repo](https://github.com/gilles-g/localpr)) | A Claude Code plugin that uses only the Python standard library. Its state is a folder of files you can inspect. | No dependencies. A token plus Host and Origin checks. Atomic writes. Re-anchoring that tolerates whitespace changes: exact, then rstrip, then strip, then normalized. A verdict recorded per comment. | Its anchor window is the commented lines plus 2 on each side. How far the re-anchoring search reaches beyond that is not documented (unverified). |
| **nittle** ([site](https://nittle.dev/)) | A single binary with an embedded web client, optional LSP, and MCP. | Keeps "Claude addressed it" separate from "the human resolved it". Shows LSP as the step after v1. | Stores its data in `~/.nittle`, outside the repo. |
| **difit** ([repo](https://github.com/yoshiko-pg/difit)) | Express plus React. A viewer with a Copy Prompt button for the agent. | The familiar Files-changed layout. Agent comments preloaded as JSON through `--comment`. | Comments live only in localStorage, so the agent can't read them. Whether "Viewed" resets when the diff changes is undocumented (unverified). |
| **diffity** ([repo](https://github.com/nilbuild/diffity)) | A desktop app with `/diffity-review` and `/diffity-resolve` skills. | Separate skills for reviewing and resolving. Agent comments are labeled in the UI. | As a desktop app, it can't run in the verse. |
| **nikophil/claude-reviews** ([CLAUDE.md](https://raw.githubusercontent.com/nikophil/claude-reviews/main/CLAUDE.md)) | A Node server plus a mod that wakes the idle session. | Token auth on localhost. Content anchors with 3 lines of context. A mod that calls `$.prompt.submit`, which becomes our wake-up in v1.5. | Stores sessions in `~/.local/share/claude-reviews`, not in the worktree. |
| **hunk** ([docs](https://www.hunk.dev/docs/agents/comments-and-annotations/)) | A TUI with a `--web` mode. | Notes from agents start hidden. | Agent notes are not persisted: "Closing the window discards them". |
| **revdiff** ([repo](https://github.com/umputun/revdiff)) | A Go TUI plus a Claude plugin. | A comment containing `??` or "explain" is a question to answer, not a request to change code. | Annotations are exported only on demand: press `O` with `--output` or `--post-flush-command` set, or quit. |
| **Critic** ([schema](https://raw.githubusercontent.com/jensl/critic/stable/1/installation/data/dbschema.comments.sql)) | Opera's code review system. | An `addressed` / `addressed_by` state, set when a later commit touches the commented lines. | It resolves comments automatically. |
| **Gerrit** ([GitPositionTransformer](https://gerrit.googlesource.com/gerrit/+/master/java/com/google/gerrit/server/patch/GitPositionTransformer.java)) | Code review that ports comments to new patch sets. | Maps positions by hunk offset. When a range conflicts, the comment falls back to file level. When the file is gone, it falls back to patchset level. Comments are never dropped. | |
| **Phabricator** ([inlines](https://secure.phabricator.com/book/phabricator/article/differential_inlines/)) | Code review with "ghost" inline comments. | Ports comments aggressively and shows them faded with a link back to the original, because it "can not know if the change addressed the inline". | |

### 2.2 DeltaDB: verdict

- **What it is.**
  - DeltaDB is Zed's version control, built on operations and CRDTs. It records every edit made between commits with a stable identity, and "every reference is anchored to a delta instead of a line number" ([introducing-deltadb](https://zed.dev/blog/introducing-deltadb), [agentic-xanadu](https://zed.dev/blog/agentic-xanadu)).
  - It ships inside **Delta**, which entered public beta on 2026-09-16. Delta runs on the web and as a download for macOS, Linux and Windows ([delta-public-beta](https://zed.dev/blog/delta-public-beta)).
  - Reviews happen in an isolated copy of the worktree. Comments can be attached to lines, plan steps or thinking blocks ([introducing-delta](https://zed.dev/blog/introducing-delta)).
- **Status.**
  - It is closed source. Zed promised to open-source it on 2025-08-20 ([sequoia post](https://zed.dev/blog/sequoia-backs-zed)), but I found no public source code or license.
  - The only public piece is [`delta-claude`](https://github.com/zed-industries/delta-claude), licensed AGPL-3.0-only.
  - DeltaDB can't be used as a library. Adopting it would also mean adopting a separate product and version control system, which conflicts with "local, inside the verse".
- **Why we can't copy the mechanism.**
  - Character-level anchors work only because every keystroke is captured as a CRDT operation.
  - Zed's open-source `Anchor` ([anchor.rs](https://raw.githubusercontent.com/zed-industries/zed/main/crates/text/src/anchor.rs)) holds a Lamport timestamp, an offset and a bias, plus a `buffer_id`. Deleted text is kept as tombstones.
  - Git only sees snapshots, so vr has to re-anchor heuristically.
- **What we borrow:**
  1. Store a rich anchor and resolve it lazily against whatever code is on screen. Never trust a stored line number.
  2. Keep the original snippet, so every thread can show the code **as written** and **as it is now**.
  3. Link each conversation to the change that ended it: the resolving commit (or `worktree` if uncommitted), plus the Claude session id.
  4. Treat comments as an append-only history, each with an author and a time.

### 2.3 Best practices adopted

| Practice | Source | In vr |
|---|---|---|
| Comments persist outside the browser, where the agent can read them | difit (localStorage only), hunk (notes discarded) | Markdown files in the worktree |
| A conversation's status is separate from whether its anchor is fresh | [GitHub](https://docs.github.com/en/rest/pulls/comments), [Gerrit NoteDb](https://gerrit-review.googlesource.com/Documentation/note-db.html) | `status` is stored; `anchorState` is derived |
| Never drop a thread; show it as an outdated ghost | Phabricator; Gerrit `BestPositionOnConflict` | The thread stays in the panel, counted with its file, keeping its original snippet; **Now** shows the nearest current code |
| Never resolve automatically; suggest instead | Phabricator, Critic, crit, nittle | A "code changed, resolve?" badge |
| Agent comments look different | [Critique](https://abseil.io/resources/swe-book/html/ch19.html) ("styled differently") | Violet accent bar, a "claude" chip, and a "By Claude" filter |
| Quick resolves like Done and Ack | [Gerrit UI](https://gerrit-review.googlesource.com/Documentation/user-review-ui.html) | Resolve as fixed, answered or won't fix |
| Drag across line numbers to select a range; "+" in the gutter | [GitHub](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/commenting-on-a-pull-request) | `enableLineSelection` and `enableGutterUtility` |
| "Viewed" resets when the file changes | Our choice (difit's behavior is unverified) | localStorage keyed by patch hash |
| No unauthenticated bind to 0.0.0.0 | Plannotator's opt-in `PLANNOTATOR_REMOTE=1` mode binds 0.0.0.0 with no authentication | Token cookie plus a Host and Origin allowlist |
| No `git status` polling on a large repo | crit issue #1246 | `stat()` on HEAD, the index and `threads/` only |
| Several anchor selectors, tried in order: position checked against the quote, then context | [Hypothesis](https://web.hypothes.is/blog/fuzzy-anchoring/) (its position step follows an XPath step); [W3C Web Annotation](https://www.w3.org/TR/annotation-model/) defines the selector types but no order | The pipeline in §3.5 |

---

## 3. Design v1

### 3.1 Architecture

```
 Mac browser ──HTTP/SSE──▶  vr serve  (python3 stdlib, 0.0.0.0:4800, one per verse)
  (token cookie;            │  ├─ /api/diff,file,log ──▶ git diff / show / log  (per worktree, via snapshot())
   @pierre/diffs            │  ├─ /api/threads       ──▶ store.py ─┐
   from jsDelivr)           │  ├─ /api/events (SSE)  ◀─ stat-watch: HEAD, index, threads/
                            │  └─ job queue (1) ──▶ nice claude -p … stream-json ─┐
                            │                                                    │
 terminal Claude ──/v:review──▶ vr CLI ──────────────▶ store.py ─┤               │ edits worktree
 (and you)                                                       ▼               ▼
                          <worktree>/project/reviews/<key>/threads/*.md     <worktree>/src
                                    │ mirror on write
                                    ▼
                          ~/.local/share/vr/archive/<worktree-dir>/<key>/
```

- **One package, two front ends.** The CLI and the server share `store.py`. CLI verbs write the files directly under the same lock, so the CLI works even when the server is down. The server notices the change through its mtime watch.
- **Change detection.** Every 2 s the server calls `stat()` on `<gitdir>/HEAD`, the branch ref, `<gitdir>/index` and `threads/`. It also refreshes on window focus, on the `r` key, and when a Claude job finishes. It never runs `git status` in a loop.
- **`snapshot()`, one helper for the working tree.**
  - Plain `git diff` can't show untracked files, and `git add -N` would change your real index.
  - `snapshot()` instead copies the worktree's index to a temp file and runs `git add -A` and `git write-tree` with `GIT_INDEX_FILE` pointing at that copy. It returns a tree sha.
  - The worktree diff is `git diff <merge-base> <tree>`. The pre-Fix snapshot that drives "since Claude" uses the same helper, so files Claude creates with Write show up too.
  - The real index is never touched. `.gitignore` still applies.

### 3.2 How it runs in the verse

| Item | Value |
|---|---|
| Code location | Code goes in `/opt/verse/plugins/v/vr/` (the package) and `/opt/verse/plugins/v/bin/vr` (the shim), next to `v-kb`, so `vr` is on PATH in every verse. The UI goes in `/opt/verse/plugins/v/vr-ui/` and the skill in `/opt/verse/plugins/v/skills/review/SKILL.md` (`/v:review`). The same change adds `reviews` to `PROJECT_DIRS` in `bin/v-kb` and mentions it in the v plugin README. Placement is confirmed with `verse:modify` before any code is written (Q1). |
| Launch | `vr open [worktree]` starts `vr serve` if it isn't running. It uses nohup and keeps the pidfile and token in `~/.local/state/vr/`, with the log at `~/.local/state/vr/serve.log`. A stale pidfile is detected by checking whether the pid is alive. `vr open` always reprints `http://$VERSE_HOSTNAME:4800/?t=<token>&wt=<path>`. `vr status` and `vr stop` manage the server. vr is not part of process-compose, so it survives restarts of the Ed stack. |
| Port | `4800`, which avoids 3000, 4000, 5100, 5432, 6070 and 9200. Override with `VR_PORT` or `--port`. |
| Auth | A 32-byte token in `~/.local/state/vr/token` (mode 0600). Opening the link with `?t=` sets an HttpOnly cookie. Every `/api` call needs the cookie and a Host of `$VERSE_HOSTNAME:4800`, `localhost` or `127.0.0.1`. POSTs also need a same-origin Origin. There is no unauthenticated mode, because the server can start Claude with edit rights. |
| Scope | Every worktree listed by `git -C ~/zen worktree list --porcelain`, chosen from a picker in the header. |
| Assets | `index.html` imports `@pierre/diffs@1.6.4` from jsDelivr, pinned to the exact version. SRI covers the entry module only: the grammar chunks it imports later can't carry an integrity hash. The Mac browser has internet access, so the verse holds no bundle and runs no esbuild. Fallback, only if Q6 rejects external loads: a vendored esbuild bundle in `vr-ui/vendor/`, built by the maintainer in a scratch directory, never inside zen. Its size is unmeasured; the npm package unpacks to 11.4 MB before pruning. |

```
/opt/verse/plugins/v/
  bin/vr                     # shim: python3 -m vr
  vr/  __init__.py store.py anchor.py gitx.py server.py runner.py cli.py
  vr/tests/                  # python3 -m unittest
  vr-ui/index.html app.js style.css + one ES module per concern (CONTRACT.md 'vr-ui/')
  vr-ui/claude-rules.md      # appended system prompt for claude -p
  skills/review/SKILL.md
```

### 3.3 UI

The file names in the mockup are illustrative.

```
+--------------------------------------------------------------------------------------------+
| vr [studio-i18n v]  ed/develop → worktree (dirty) [worktree|HEAD|since Claude|commits▾] [unif|split] ⟳ |
|                                   Claude: running T-003 fix 14s [Stop]                      |
+---------------------+-------------------------------------------+--------------------------+
| FILES 46 +3093/-437 | lib/i18n/loader.go          +18 -4 [viewed]| CONVERSATIONS            |
| filter [______]     |  40    // one file per locale               | [Open 5][My turn 2]      |
|  app/api/i18n.go  1 |  41    files, err := filepath.Glob(...)   | [By Claude 1][Resolved]  |
| >lib/i18n/loader 2● |+ 42    for _, f := range files {          | [All]                    |
|  frontend/…/X.vue   |+ 43      data, err := os.ReadFile(f)      | ------------------------ |
|                     | ┌ T-003 · open · ⚠ code changed ────────┐ | ● T-003 loader.go:42  ⚠  |
|                     | │ you  10:12  ReadFile error dropped…    │ |   claude: "Load now…"    |
|                     | │ claude 11:20  Load now returns it.     │ |   my turn                |
|                     | │   ▸ 3 tool calls · est. $0.09 · 4 turns│ | ● T-005 i18n.go:88   ?   |
|                     | │   unverified: run ed:check             │ |   waiting on claude      |
|                     | │ [as written | now]                     │ |   T-001 loader.go:12     |
|                     | │ [reply……………] [Ask Claude ▾] [Resolve ▾] │ |   outdated @be514a3      |
|                     | └────────────────────────────────────────┘ | [Send 3 to Claude]       |
|                     |  44      if err != nil { return nil, err } |                          |
+---------------------+-------------------------------------------+--------------------------+
```

- **Center.**
  - One `FileDiff` from `@pierre/diffs` per changed file. Files render lazily as they scroll into view (IntersectionObserver).
  - Unified view is the default, with a toggle to split. Word-level highlighting uses `lineDiffType: 'word-alt'`.
  - `loadDiffFiles` expands context from `/api/file`. A patch alone doesn't say where the file ends, so the server sends each modified or renamed file's length (`newLines`), and a last hunk that already reaches the end gets no trailing "More unchanged context may be available" row. Lockfiles and patches over 400 KB arrive collapsed, with a Load diff button (Enter, `za` or `zo` on the header does the same); their threads are placed once loaded. The server pairs each file with its own patch chunk (git prints a type change, file to symlink or back, as two sections under one `diff --git` header; they stay one chunk, and the UI diffs the old text against the new as one file, so both halves show). Each file carries the sha1 of its chunk: the size check, the viewed key and the reuse of unchanged files on refresh all rest on it.
  - Viewed files collapse to their header (quiet: no fill, the name and stat muted as in the tree). vr detects renames (`-M`) but not copies: a copied file shows as added (**A**), so its whole text is reviewed, not just its edits against the source (git would only find a copy of an unchanged file with `--find-copies-harder`, which scans every file of the tree). Pure renames, mode-only changes, empty files and binary files have no body: the header carries a note instead ("Renamed, no content changes", "Mode changed", "Empty file", "Binary file"), and their threads show in the panel only. The note is never cut (it drops whole, see below), and these files show no "+0 −0": a binary file shows a **bin** chip where the line counts go, in the tree and the header (git counts no lines in it), and the others show no counts at all.
  - "Viewed" is per version of a file, and each compare view (Worktree, HEAD, Since Claude, a commit range) keeps its own marks, since one file has a different patch in each: switching views neither drops a mark nor calls the file changed. A file you marked viewed that has changed since (in the same view) shows again, with a **Changed since viewed** badge in its header until you mark it again. Toggling Viewed from the keyboard keeps focus on the checkbox, also when the "Unviewed first" sort moves the file. Refresh, a live update or a git change keeps the first file on screen where it was (a file above that grows or shrinks, such as one that changed since viewed, moves nothing you are reading); when that file itself changed, its header stays where it was.
  - A comment draft follows its code: when the diff under it is rebuilt (an edit, a commit, a compare switch), its lines move to where the same text now is (nearest their old place, with a toast when they moved). When the text is gone (an uncommitted line in a HEAD view, rewritten code) the draft stays with its text, says its lines changed, and cannot post until you pick lines again or they come back (a `git stash` then `git stash pop` brings the draft back to its lines, with a toast); it never posts line numbers that now mean other code.
  - Text typed and not sent is never dropped silently: when its view goes (a worktree switch, one deleted or removed, the server now serving another repo, a thread leaving the list after a checkout, the draft's file leaving the diff), it lands in a **Not sent** card at the top of the threads panel, saying what happened, with Copy per text and Dismiss. Reloading or closing the tab with typed text asks first; after a reload the text (and what the card held) is back in the Not sent card, "typed before the page reloaded".
  - Between hunks, and after the last one, the separators count the unchanged lines ("7 unmodified lines"; none after a hunk that reaches the end of the file). They use the page's quiet subtle background and muted text (4.5:1 or more in both themes).
  - A file header's **+ Comment** comments on the top of the file: line 1, on the old side for a deleted file (the server has no whole-file anchor, so the draft says "file:1 (top of file)"). It is hidden for binary and empty files. A thread on a binary file (made with the CLI) shows "binary file, no code excerpt" instead of a code block.
  - The range line under the worktree picker names the base; when the base ref is unknown (or shares no history with HEAD) the server diffs from the root commit, and the line turns amber and reads "base not found: root → worktree", its tooltip saying to set `VR_BASE`. `vr open` prints the same warning.
  - A worktree deleted on disk while open answers 410 on every route. The UI drops its view and stops its event stream, but keeps naming it (the picker reads "wt-admin-auth (no longer on disk)", the URL and title stay) until you pick another: the pane says it is gone and offers **Open** on the worktree it would fall back to (see below), the threads panel says its threads stay in the vr archive, the compare modes and the Commits menu are disabled (their tooltip, and `<Space>c…`, say to pick another worktree), and any reply or comment text not yet sent goes to the Not sent card. `git worktree remove` on the open worktree is handled the same way ("wt-admin-auth was removed from this repo's worktrees", the picker reading "(removed)"). Refresh only checks again (a toast while it is still gone; it reloads once it is back), and refocusing the window does nothing. A `?wt=` written another way (a trailing slash, `./`, `..`) or naming a directory inside a worktree opens that worktree, and the URL is corrected without a word. With no `?wt=` the page opens the fallback worktree silently: the one `vr open` started the server for (`VR_HOME`, reported as `home` by `/api/worktrees`), else the main checkout when it is on a branch to review, else a worktree on one, never just the first listed (which could be an empty side branch). A `?wt=` that is unknown, or names a deleted worktree, falls back the same way, in its default view (the URL's mode and commits belonged to the one asked for) with a toast saying so (a deleted one's threads stay in the archive). A worktree the server stops listing while open because it now serves another repo falls back the same way, with a toast, as soon as the event stream, a Refresh or a diff load notices.
  - **Views and the URL.** The URL holds the view (`?wt=&mode=&from=&to=`, one commit as `to=` alone, shas in full as the server resolved them). A view you pick (a compare mode, a commit, a worktree) gets a history entry once it loaded, so Back and Forward move between views; reloads and corrections replace the entry. An unknown mode, a since view the server has no snapshot for, or a commit that is not one of the branch's (merge-base..HEAD: an unknown sha, main's commits, a commit an amend replaced) falls back to the worktree with one toast ("Commit 80271eb is not on feature/rate-limits; showing worktree"); a bare `mode=commits` shows the HEAD commit. The server refuses those commits itself, so no diff, and no thread, is ever made on code outside the PR. Mode buttons pressed before the worktree list loaded go through start-up, as Refresh does. A switch that fails (server down, a 5xx) keeps the diff on screen with its own labels and toasts once; with no diff on screen, the pane says why with a Retry, and the threads panel loads anyway, under a line saying they are not placed in the code (no thread is called "not in this diff", and the tree shows no counts rather than "0 files").
  - **Loading and failures.** While a diff loads over one on screen, a small "Loading diff…" pill stays in view at the top of the pane; the threads panel says "Loading threads…" (no filter counts) until its first list, or the error with a Retry. If the worktree list fails at start, the pane says whether the server is unreachable or erred, with a Retry; Refresh retries the whole start, and restarts a live-update stream that gave up. Expanding unchanged lines when `/api/file` fails redraws the file (its diff intact) under a "Could not load the unchanged lines" banner; expanding again retries. A failed Load diff keeps a Retry button. Refresh rebuilds any file whose render or load failed. Network failures read "the vr server is not reachable" and a proxy's HTML error page reads as its HTTP status; every failed action toasts "Could not <action>: <reason>". Refresh shows "Loading diff…" at once, before the worktree list is in. A request with no full answer in 20 s is given up: "the vr server is not answering (no reply in 20 s)" (a stopped or deadlocked server would otherwise leave the page waiting for ever; Refresh says it as soon as the worktree list times out).
  - **Live updates.** The browser's EventSource retries a dropped stream itself, but gives up on an HTTP error; the UI then re-lists the worktrees (the server may refuse this worktree now: deleted, or a restart for another repo, handled as above) and otherwise reconnects with backoff (1 s, doubling to 30 s). While it is down (after 2 s, so a blip shows nothing) the header says "vr server not reachable · retrying" in words beside the grey dot, until it reconnects. A hung server keeps the connection open and sends nothing, which the browser never reports, so the server sends a ping event after 15 s of quiet and the page counts a stream silent for 35 s (or one that never opens) as down: the dot greys, the notice shows, and it reconnects with the same backoff. Whatever changed while the stream was down is refetched when it reopens (the diff first, then the threads against it, so a restarted server's unknown tree never shows as an error). The stream's opening event carries the server's since-Claude snapshot, so after a server restart (which loses it: it is kept in memory) **since Claude** disappears. Jobs the server no longer lists after a reconnect died with it: they end as "stopped" with "The vr server restarted; this run was lost.", so the job bar, the badge and the Ask menu stop waiting. A job never goes back a state (queued, running, ended): a request's answer that arrives after the stream already moved the job on is dropped. A git change also refreshes the picker's branch names; in commits mode, a picked commit that an amend or rebase took off the branch is named in a toast (the diff keeps showing it).
  - The folder and file headers stick to the top of the diff (the folder's above the file's); a file box clips its content, so nothing of the previous file shows under them. A long folder label is cut at its start (the shared prefix first), as the tree cuts it, and a long file name ends in an ellipsis. A file header's extras (the counts, the thread badge, "Changed since viewed", the note) drop only when the name needs their room, the note first and the counts last, whatever the width; a rename's old path (and, outside a folder group, the directory) takes only the room left over, cut at its start, so it gives way before any extra. Nothing overlaps the badges or widens the page. The status letter's tooltip says it in words: "Renamed from internal/metrics/prom.go", "Type changed (file → symlink)", "Modified (mode 100644 → 100755)", "Added (symlink → default.yaml)", "Added (mode 100755)"; T is coloured like M. A symlink's body (its target) shows no "No newline at end of file" marker: git stores every link target without one.
  - A folder header offers **Mark all viewed**; once every file is viewed it reads "✓ All viewed" with **Undo**.
  - **Threads are not drawn inside the code** (changed 2026-12-01; the mockup above predates it). Their lines are tinted in one range colour (indigo, never a diff colour), open threads softly (the gutter always; the code only on context lines, so added and deleted lines keep their colour) and the open, hovered (in the panel) or keyboard one strongly, with a bar on the gutter's code edge; a new comment's lines and the key cursor's selection get the selection (accent) colour instead. The library's hover **+** sits at the gutter's left edge, clear of the line number, and shows on the hovered row only. The first line carries a `T-003` tag at its start, in the gutter (which makes room for it), so it never covers code or changes a row's height; in split view the tint and tag are on the thread's own side only. Clicking a tinted line or the tag opens the thread in the right panel. Threads that start on the same line share one tag, `T-038 +1`, naming the open one (else the first); a click opens the named thread, or the next one on the line when the named one is already open. The tint is a `<style>` that `ranges.js` puts into each file's shadow root, because `@pierre/diffs` has no range-highlight API; it is repainted after every render, including a unified/split switch.
  - The file filter matches full paths, ignoring case and accents ("debit" finds "débit"), and opens folded folders while set (their fold is kept; a folder row's click, Enter, `h` or `l` folds nothing then, and its tooltip says why); it highlights the match in the highlighter yellow, also across the folder / name boundary (each row marks its part), counts "2 of 7 files" and says when nothing matches. A rename also matches by its old path; its row then says where it came from ("from internal/util/", its old folder when only the folder changed, else the whole old path, cut at its start), with the match marked there. While the filter is set a folder row counts the threads of its matching files only. Enter in the filter goes to the first match; with the filter emptied it keeps the cursor on its row. A narrow tree drops its +/- counts before it cuts names.
  - Zones: left is files plus the diff controls (worktree; then compare as one segmented control on a row of its own, with **Since Claude** hidden until a Fix has run, so its appearing moves nothing; then a separate **Commits ▾** menu beside Unified/Split); middle is code; right is threads, including the new-comment box. Buttons and segment labels are in sentence case (Worktree, Unified, As written, + Comment, Show, Fix anyway); git refs and paths in mono keep their own case.
  - A mouse drag from deleted lines into added ones (or back) comments on the end side's part of the selection, the lines on that side inside it, and the selection shown is trimmed to the same lines (a comment anchors to one side).
  - At phone width a file picked in the tree lands just below the sticky folder header (the page's scroll padding, as the diff pane's own).
  - **One thread-count badge** (a speech bubble and the open count) is the only thread-count UI: on tree files, tree folders (also when folded: the sum of its files), diff folder headers and diff file headers. It is pink when any open thread is your turn, violet when open threads wait on Claude, and a quiet outline with the total when every thread is resolved; its tooltip spells it out ("2 open threads · 1 your turn").
- **Thread card.**
  - The body of an open thread, under its row in the right panel; row and card sit in one box with an accent border. The row's first line carries the id, location and badges; the card adds the code excerpt (labelled with an outlined anchor-state badge: moved, changed, outdated, or **uncommitted** for a thread on uncommitted lines in the HEAD or commits view, which never shows those lines: such a thread is "not in this diff", like one whose file is not; a thread that is not pinned is labelled in the pin words instead, so a resolved lost thread reads "lost"; for an unpinned open thread the pin box under it says the state, so one card never has two words for one state), the conversation, the reply box and the buttons. Authors are plain coloured names (**you**, **claude**) followed by the time, not badges. Claude actions (Ask Claude, Send to Claude, Verify, Update) share one violet button style. Violet means Claude only: the brand, which-key groups and the VISUAL mode use other tokens.
  - An **As written | Now** toggle renders the stored snippet next to the current range as a mini diff. Both show the same window: the commented lines (tinted, with the ▌ mark) and as many context lines before and after as were stored, so toggling never changes the excerpt's height for unchanged code. An old-side thread's excerpt is labelled with the merge base it was read from ("@ base ef2e6a4"), and its Now reads "deleted on the branch · as at base ef2e6a4" (those lines never change, so "unchanged since written" would say nothing). If the current code can't be loaded, Now says "Could not load the current code: …" with **Retry**; a live update while it loads doesn't leave it on "loading…".
  - The pin box of an unpinned open thread has one layout for every pin state: the reason (with the commit that changed the lines, for an outdated one) on its own line, then its buttons together: Resolve as fixed, Repin, Repin to selection, Ask Claude to verify and Clear for outdated; Repin, Repin to selection, Ask Claude and Clear for orphan and lost. **Repin** (to L…) shows only when the server found where the code is now. **Repin to selection** pins the thread to lines you pick: select them in the diff (a drag or click on line numbers opens the comment draft, whose range it takes; in the Worktree view, on the thread's side), and the button turns primary and names them ("Repin to L31–33"); without a selection its tooltip says what to select. An empty draft closes once used. The row above already carries the pin badge, so the box doesn't repeat it.
  - The **Now** excerpt of a thread whose lines were removed (outdated, file still there) shows the nearest current code, the same window as **As written**, around where the lines were ("lines removed · nearest current code"), as `vr show --now` gives Claude; a deleted file says it is not in this view.
  - A live update (a CLI write, Refresh, a refocus) re-lists every thread, but a card whose thread did not change keeps its DOM: a text selection in a comment, the focused button and an open menu survive.
  - While Claude runs, its reply streams into a live bubble, with a one-line badge per tool call (cut with an ellipsis inside the card; the tooltip has the whole call). A finished run shows its cost, marked as an estimate ("est. $0.21", D7; the tooltip says it is not a bill), its turns and its permission denials, each listed ("Bash: rm -rf /tmp/x"). A Fix run also shows **unverified: run ed:check**. **Stop** turns the badge to "stopping…" (and disables itself) until the process exits; a stopped or failed run keeps what it streamed, muted, and a stop by the user reads "stopped by you", not an error. Ask > Answer is disabled while it is your turn (Claude spoke last: it would only restate it); Fix stays, except on deleted lines; on a resolved thread the Ask menu hides. A denied tool call's chip is red. A finished Fix lists the files it changed with a **Show since Claude** button. On a resolved thread the run stays in the card while it is on, or when it ended no earlier than the resolution (the run resolved it); a resolve after the run hides it, the same on an open page and after a reload. The server keeps one pre-Fix snapshot per worktree, the latest Fix's, and each Fix job names the snapshot it took (`job.since`), so only the card whose job took the current one has the button; an earlier Fix's card lists its files without it (the compare would show another run's edits), and the button leaves its card as soon as a newer Fix takes a snapshot. While a job is queued or running on a thread, its row's first badge reads **Claude queued** (outlined) or **Claude running** in place of the turn, and the pin badge stays.
  - A card does one thing at a time: while a reply, resolve, send, repin or ask is in flight its buttons are disabled and a repeat (double click, a key pressed twice) is ignored. A reply in flight dims the box and its button reads **Posting…** (a new comment's draft does the same with **Saving…**, and a failed save leaves Comment disabled if the draft's lines changed meanwhile); a reply or comment over the server's 1 MB limit is refused without being sent ("request too large (limit 1 MB)"); the box empties as soon as the comment shows in the conversation (the live update can beat the POST's answer). Every card button and thread key follows the thread's `can` from the server (one sentence per action, `null` when it applies): a button is disabled with that sentence as its tooltip, and its key toasts it. So while a Claude run is queued or running on the thread, Resolve, Send to Claude and the pin box's buttons are disabled with the reason ("Claude is fixing T-004; resolve it when the run ends"), the `s…`, `dd`, `S` and `a…` keys toast it, the Ask menu waits, and **Clear N lost** and **Send N** skip the thread (§3.6); a job's start or end re-lists the threads so `can` follows it. A refusal that holds only while a run is on (the server's error names the job) clears from the card when that run ends. The server backs this up: resolving a resolved thread, reopening an open one, or sending one that can't be sent is a 409 (a stale tab gets the warning), and **Send N to Claude** checks and sends under one lock. Only the card's own Resolve menu sends the reply box text as the closing comment; a resolve key never posts a draft. Keyboard Ask toasts success only once the job is queued; a refusal toasts and shows in the card, scrolled into view clear of the sticky header and the Send / Verify footer, with **Fix anyway** only for the dirty-file guard (the one refusal the server marks as overridable). A card error that only said the server was unreachable clears when the live stream reconnects.
  - Comment bodies reflow: a single newline is a soft break, so text an agent wrapped at 72-80 columns reads as prose in the narrow panel. Links keep balanced parentheses, as GFM does (`https://en.wikipedia.org/wiki/Token_bucket_(algorithm)`, bare or in `[text](url)`); a bare URL's trailing punctuation and an unopened `)` stay outside it.
  - The Resolve menu offers Fixed (code change), Answered, Won't fix and No reason (`sm`, the help's words too; it shows as Resolved); the resolution words label resolved threads (plus Discarded), the toasts, and the event chip of the resolve that stands (earlier, reopened resolves read Resolved). A resolve or reopen toasts its result; a resolve's toast offers Reopen. Toasts sit bottom centre, clear of the panel's buttons, in a polite live region (errors are alerts); a toast never stacks on its repeat: one about the same thing (the same thread, the filter cycle, or else the same message: `yy` five times, an Esc-armed draft warning) takes the old one's place with a fresh timer, and at most three show: past that the oldest plain (ok / info) one goes first, then the oldest error, an undo (Reopen) last, so chatter never pushes out an error or an undo. A failed thread action reads "Could not resolve T-043: <reason>"; a resolve that loses a race names what stands ("it was already resolved (Won't fix · Claude)."), and the card's error goes once it shows the resolution. With nothing to do, Space s, Space u and Space a each answer with one info sentence ("Nothing to send.", "Nothing to update: …", "No changed threads to verify."); keyboard refusals are sentences too ("It's your turn on T-006: reply first."). A toast's timer pauses while the pointer or focus is on it. Sending says "Sent T-002, T-005 to Claude" from every entry point. A job you stopped shows "stopped by you"; one the runner stopped (timeout, shutdown) shows as stopped, with why.
- **Right panel (the only place threads show).**
  - Filters (one segmented control, as compare and diff style are, a little tighter, so the five usual filters fit one row of the default 380px panel; with Unpinned too, a panel too narrow for six on one row lays them out as two even rows of three, decided by the panel's width alone, so counts arriving never re-wrap the row and push the list down; kept per worktree, so Unpinned picked for one worktree's triage never opens another on an empty list, and a filter that hides every thread says so with a "Show all N" button): Open; **My turn**, derived as "you are not the last author"; **Unpinned** (§3.5, shown only while some thread is unpinned or it is the filter, so the filters fit one row in a narrow panel); By Claude, meaning threads Claude resolved; Resolved; and All.
  - Each row: a state dot (pink your turn, violet Claude's, a hollow ring when resolved), the id, the location and a muted comment count; then at most two badges: the turn (**Your turn**, **Waiting on Claude**, **Sent**) or, once resolved, the resolution (Fixed / Answered in green, others neutral, "· Claude" when Claude resolved it; never violet); then one of: **Claude running**, the pin state (an outlined badge, only when not pinned), or **not in this diff**. Line 1 keeps the id, the location and the count together (the location is cut with an ellipsis only when that part alone is wider than the row; its tooltip is the full path and range); the badges follow on the same line when both fit, else on a line of their own below (a running job's badge too), and in a row narrower than 320px they always do, so every row reads the same; an old-side location reads "Makefile:1 (old)", as the draft and status line do. Line 2 is the title (2 lines at most), line 3 the last reply (a repin note is bookkeeping and never shows there, as it never counts for the turn). The count and line 3 include a late reply (§3.6), which only the turn skips.
  - A rebase, merge, cherry-pick, revert or `git am` stopped half way (or unmerged index entries with none) shows a warning note at the top of the panel, from `/api/diff`'s `repoState` (`gitx.repo_state`): "Rebase of feature/rate-limits in progress · router.go unmerged: pin states are provisional until it is finished or aborted, so Update, Clear and Verify wait." A merge adds that the files it brings in show as changes of this branch until it is committed (the merge-base moves only then). Mid-rebase HEAD is detached on a partial history, so most threads read orphan or lost; the box still counts them, but **Update**, **Clear N lost** and **Verify N changed** are disabled with the reason, their keys toast it, and the server refuses repin, auto-repin, discard, triage and verify while it lasts (`pin.why_held`, 409). In the worktree view a conflicted file's letter is **U** (red, "Unmerged: a conflict git is waiting for you to resolve"); its text there is the snapshot with the conflict markers.
  - After a checkout to a branch with no threads, the list says where the review went: threads are keyed per branch, so "This branch has no threads. feature/rate-limits has 36: check it out to continue that review." (`/api/threads` `others`, from the worktree's other review folders).
  - An "N unpinned" box above the list carries **Update** and **Clear N lost** (§3.5). Its summary wraps inside its part, so **Show** keeps the end of the first line, and a long Update label wraps inside the box.
  - Clicking a row expands it in place (the row is the card's header), puts its box at the top of the panel just under the sticky header, and scrolls the code to its lines; clicking it again closes it. When the panes change shape (Shift-Esc maximizing or restoring, a pane shown or hidden) the rows rewrap, and the thread at the top of the panel (the open one when it is on screen) keeps its place under the header. A new comment's box sits at the top of the panel, also scrolled clear of the header.
  - A thread opened from elsewhere (a new comment, a tinted line, the job bar) that is outside the current filter shows at the top of the list marked "outside filter"; the filter itself never changes. A thread you just resolved, reopened or replied to stays in view until you move on, and so does the open thread when it leaves the filter for any other reason (resolved from the CLI or another tab, or by a Claude Fix/Answer/Verify run): it keeps its reply text, focus and run result, marked "outside filter".
  - The **Send N to Claude** footer button marks only open threads waiting on Claude (your-turn threads are skipped); it hides when there is nothing to send.
- **Compare menu.**
  - worktree, the default (merge-base to `snapshot()`).
  - HEAD.
  - **since Claude**: the snapshot tree taken before the last Fix job, held in memory. It answers "what did Claude just change?".
  - **commits**: a list from `git log --oneline <merge-base>..HEAD`. Pick one commit, or shift-click (Shift-Enter) a second for a range, and `/api/diff` diffs that base and head. The range anchor is a sha (a log refresh can't shift it) and is restored from the URL after a reload; every commit in the range is highlighted. Short shas are 7 characters everywhere. `<Space>cc` opens the list with focus on the selected commit, so `j`/`k`/Enter work in it. Every pick closes the list, a range too (reopen it and Shift-Enter another commit to extend from the anchor), so focus never stays on a hidden commit for Space to press. The range line and the Commits button write one separator, 'from → to': `main → worktree`, `main → HEAD`, `before Claude → worktree`, `666f9e8 → 1b0470f`.
- **Keys.** Neovim-style, in `vr-ui/keys/`. `?` (or the **? keys** button in the status line) lists every binding; this is the outline.
  - **Windows.** Three windows (files, diff, threads), each with its own cursor; Ctrl-h / Ctrl-l move between them, and a click in a zone, or focus moving into it (Tab, a skip link), makes it the keyboard window (leaving visual mode, without revealing or maximizing anything); a focused tree or thread-list row is also that window's cursor, so Enter acts on it. A text box only drops a pending sequence (`r` types in the thread zone from the diff). A control left focused in another zone is blurred when a key moves the window, so the next Enter or Space acts in the new one. **Shift-Esc** maximizes the focused zone (the one holding keyboard focus, a text box included) and restores the layout; moving to another window while maximized maximizes that one instead. While maximized the header's pane buttons show off; a pane button or `<Space>e`/`<Space>t` restores the layout (showing that pane), and never stores a hide. Showing a pane leaves the keyboard window where it is, so a count or verb typed next still acts there (Ctrl-h / Ctrl-l go to the pane); hiding the pane the keys are in moves them to the diff. The side zones resize by dragging their borders (double-click resets), or from the keyboard: each border is a focusable separator (after the files pane and before the threads in the Tab order) where the arrows move it 16px (64px with Shift) and Home / End give the narrowest and widest; widths persist per browser and are re-clamped (not re-stored) when the window narrows, so the diff keeps at least 320px and widening restores them; the default widths are clamped the same way (the right pane gives way first). A maximized tree, like the maximized threads, keeps a readable centred column. Ctrl-w is not used, because the browser closes the tab on it.
  - **The cursors follow the open thread.** The diff cursor walks folder headers, file headers and diff lines, using the library's line selection as its highlight. Opening a thread anywhere (the list, `j`/`k` in it, a tinted line, a key) makes it the thread the keys act on while its card stays open and the diff cursor stays put (moving the diff cursor, by a key or a click on a line, a filter change, a compare switch, `Esc` or closing the card drops it; then a verb acts on the thread at the cursor, so `j` off its lines and `r` says there is no thread there, and a file header stands only for its off-diff threads the list shows), and from the list the diff cursor moves to its line; the tree follows the diff cursor, except in the files window, where the tree cursor is the keys' own. A compare switch keeps a cursor row that is on screen at its place there; when its line left the diff the cursor falls back to the nearest line of its file (else its file's or folder's header), which takes that place, so the status, the view and the next motion agree. In the threads window the focus follows the list cursor (a roving tabindex, as in the tree).
  - **Motions** take counts: `j`/`k`, Ctrl-d/u (half a page from where the view is; the cursor keeps its place on screen; in the lists a constant step, counted in full closed rows, so Ctrl-d then Ctrl-u comes back), all clamping at either end, Ctrl-e/y, `gg`/`G` (`{n}G` goes to line n of the cursor's file, its old side for a deleted file, and says so when it lands on the nearest shown line, or why a file has no lines: empty, binary, mode change only, renamed without changes, held back as large, or closed (`za`/`zo`/`zc` and Enter on such a header say the same); in the files and threads windows, row n of the list), `zz`/`zt`/`zb`, `{`/`}` hunks (a block as shown: unchanged lines expanded next to a hunk join it), `]c`/`[c` changes, `]f`/`[f` files, `]d`/`[d` folders, `n`/`N` or `]t`/`[t` threads (from the thread the keys act on, else the list cursor or the diff cursor). With no thread to act on, the keys say 'No threads yet' in a worktree without threads, or that the filter shows none, and suggest `n`/`N` only when the list has threads (in the files window, where `n`/`N` don't work, the hint says Ctrl-l goes to the diff). With no file rows (an empty view, or a filter nothing matches) the status line says so and the files-window verbs toast why; the diff window likewise says "No changes in this view" (or "No diff loaded" while there is none) and its verbs (`j`, `c`, `yy`, folds, `x`, `V`, Enter) toast it.
  - **Folds and viewed.** `za`/`zo`/`zc` act on the file, `zA`/`zO`/`zC` on the folder; `zM` closes everything, `zR` opens everything except viewed files (a tree cursor on a file now hidden moves to its folder). `x` toggles viewed (on a folder row, all its files); marking moves on to the next file and un-marking stays, in the diff and the files window alike; `X` does the whole folder. `ze` shows the unchanged lines hidden next to the cursor's block, the gap above and the one below, a step (100 lines) each, as the separators' buttons do; on a file header, and `zE` anywhere in a file, it shows all of them. The key cursor walks the lines expanded either way (also by the mouse).
  - **Visual and comment.** `V` starts a linewise selection inside one file; `c`/`i` comments on the line or selection (in the files window on the file, toasting on a folder; in the threads window it replies), `y`/`yy` yanks `path:lines` with an ASCII hyphen ('go.mod:7-9'; the files window yanks the path, the threads window the thread's `path:lines (T-NNN)`, with '(old)' for an old-side thread). The selection stays on the anchor's side; context lines are on both sides, so `j` from an old-side line moves one line, and the highlight, the status line, the comment and the yank are the same lines (in split view the library still tints the whole split rows). A selection never takes in lines it doesn't show: it stops at a hunk separator, with a toast saying `ze` shows the hidden lines, and grows on across them once they are expanded.
  - **Thread verbs** act on the thread at the cursor: Enter opens or closes it in the panel (showing the panel if hidden; on a large file's header Enter loads it first; in the list Enter goes to the thread's code), `r` reply, `s{f,a,w,m}` resolve, `u` reopen, `p` repin (to where its code is now, or to the comment draft's lines; when there is nowhere, the toast fits the pin state: "its lines were removed … av asks Claude to verify it" for an outdated thread, "its code is not found … at asks Claude" for a lost one), `p` in VISUAL repins the open thread to the selected lines, `dd` discard, `a{a,f,v,t}` ask Claude (the thread opens first, so the run shows), `S` send (says why when it can't), `w` As written / Now (says why on a binary or broken thread), `f`/`F` cycle the filter.
  - **Leader** is Space: `e`/`t` show or hide a pane, `d` split, `r` refresh, `v` sort, `f` filter files, `w` worktree, `c{w,h,s,c}` compare, `s` send open, `a` verify changed, `u` update pins.
  - The focused window is marked by an accent underline on its pane's header (for the diff, a line at the top of the pane); the keyboard-current row or header has an accent bar on its left edge (an open thread's box already has its border, so it gets none). Menus close on Esc, an outside click or a pick. A menu opened from the keyboard (Enter or Space on its summary) puts focus on its first item (the commit picker: the selected commit); `j`/`k`, the arrows and Home / End move through the items, Enter or Space picks.
  - A pending sequence shows a which-key popup, which stays open (no timeout) until the next key completes or drops the sequence, Esc, a mouse click, or focus entering a text box. Esc with a count or sequence pending cancels just that; Shift-Esc drops it too. The `?` help is a modal dialog (focus moves into it and back on close; Tab moves between the box and its × close button, which also serves the pointer and touch): `j`/`k`, the arrows, PageUp/PageDown, Space, Home and End scroll it (its hint lists them all), and any other key (Shift-Esc included) only closes it. Each binding not available in every window names where it works ('(diff)', '(files, threads)'). The status line shows the mode, window, cursor and thread (narrow screens drop the window name and the key hint); the root folder is "/" there, in the tree and in the diff.
  - A focused control keeps the keys that press it: Space and Enter on a button, a menu's summary, a select or a checkbox (Enter toggles a checkbox too), Enter on a link or input; on the tree and thread-list rows the key layer decides (Space is the leader there). In a text box (not a checkbox or select), Ctrl/Cmd+Enter sends (plain Enter is a newline, for code fences) and Esc leaves the box. Esc on an empty draft drops it; a draft with text needs Esc twice in normal mode (the warning toast then reads 'Draft discarded.'). Esc also lets go of the thread the keys act on. Clicked checkboxes, tree rows, buttons and menu summaries give focus back, so keys keep working (and Enter doesn't re-press a clicked button). `p` on a thread already pinned to its current code says so and posts nothing. In visual mode `j`/`k` stay on the anchor's side (old or new), so the status, the comment and the yank cover the same lines.
- **Small things.**
  - Comments post immediately, with no drafts and no modals.
  - Comment bodies render a hand-written, safe subset of Markdown: code spans, fences (with info strings; inside list items too, de-indented), ATX headings (shown small, under the card's own), thematic breaks, bold, emphasis (nesting as in `*a **b** c*`), strikethrough, http(s) links (with formatted text), `<https://…>` autolinks and bare URLs, and bullet/numbered lists nested by indentation. A backslash before punctuation makes it literal (`\*args`), emphasis follows CommonMark's delimiter rules and renders in linear time whatever the body, and a hard-wrapped line starting "2019. …" stays in its paragraph (a list interrupts a paragraph only from "1." or a bullet with text). Tables and quotes keep their lines. Comment prose is capped near 75 characters a line in a wide panel. A card's code excerpt tints whole lines, also scrolled sideways. The reply box fits its placeholder in a narrow panel.
  - The theme follows `prefers-color-scheme`. All colours, type sizes, spacing and radii are tokens at the top of `style.css`; the dark palette redefines colours only.
  - **Tab order and landmarks.** Skip links (files, diff, threads) are the first Tab stops; the panes are labelled landmarks; the tree is one Tab stop, its cursor row (a roving tabindex: focus follows the cursor, and Tab onto it enters the files window); fold toggles carry `aria-expanded`; every focus ring is the solid accent (3:1 or more), text fields, the reply box and the worktree select included (no faint halo), the diff's code box included (Tab stops on it when it scrolls sideways; in split view each side is a stop, and the ring frames the focused side; the ring is drawn in its shadow root, over the sticky gutter); in the dark theme every badge's text keeps 4.5:1 on its tint, also on the tree's current row (success, warning and your-turn pink are a step lighter than dark dimmed's, and the accent is too, so accent text such as the which-key's '+compare' keeps 4.5:1 on raised grounds); in the light theme the warning text is a step darker than GitHub's, so a status 'M' keeps 4.5:1 on the current row. Disabled menu items (Ask > Answer on your turn) are muted like disabled buttons, with no hover fill. In forced-colors (high contrast) mode the marks that backgrounds and shadows carried are redrawn in system colours: chosen segments, menu choices and the open commit are filled as a selection, cursor rows and the focused window are outlined, and the mode block, the live dot, the state dots, excerpt range rows and filter matches keep a mark (the diff's own comment ranges live in its shadow root and still lose their tint there). A card's code label stays one line beside a state chip: its location ends in an ellipsis (the tooltip has it all); a load error wraps whole. A selected segment is filled in both themes (the dark seg sinks to the background), and a chosen but paused one (Split in a narrow pane) has only a dashed edge. A thread row's accessible name is its line 1 (id, location, comment count, turn, pin state); its comment text is the description. Text on changed diff lines keeps 4.5:1 in both themes: the dark line tints are light (about 8% of the colour), the line numbers on changed rows use the legible `--add-fg` / `--del-fg`, and the code themes' comment grey (below 4.5:1 there) is replaced by the page's muted text; the filter counts use `--fg-muted` on the seg's muted ground.
  - At phone width (900px and under) the columns stack, with conversations first; the page scrolls instead of the panes, so the keys, the open thread and the draft scroll the page (seen down to the status line), the tree follows without pulling the page to it, and opening a thread from the list scrolls to its code only from the diff window; the diff is always unified there, and also whenever the diff pane itself is narrower than 720px (the stored setting is untouched, the split button shows paused, outlined rather than raised, with a tooltip, and a wider pane gets split back); the file list folds from its header and starts folded when the diff has more than 8 files; the status line stays fixed at the bottom, and the header stays at the top (sticky, below the safe area), so Refresh, the job bar and the server-down warning stay in view, with the folder, file and threads heads sticking under it. Under 640px, while the server is unreachable the job bar keeps only its spinner and Stop and the warning wraps onto two short lines rather than be cut; otherwise the job's words take the ellipsis, never the spinner or Stop. Fold toggles and the Viewed checkbox (its word dropped in a narrow file box) keep 24px targets, and the `?` help keeps its close at the top right.

### 3.4 Storage format

```
<worktree>/project/reviews/studio-i18n/      # gitignored (zen .gitignore:14 "/project")
  threads/T-001-app-api-auth.md
  threads/T-003-lib-i18n-loader.md
  runs/R-0007.jsonl                          # raw claude -p stream, last 20 kept
```

- The develop worktree is `~/zen` itself (`$VERSE_REPO_PATH` is `/home/dev/zen`).
- `<key>` is the branch name with `/` turned into `__`. When HEAD is detached, it is the worktree directory name.
- The base is not stored. It defaults to the merge-base with `ed/develop` and is chosen in the compare menu.
- Every write is mirrored to `~/.local/share/vr/archive/<worktree-dir>/<key>/`, and `vr restore <key>` copies the mirror back.

**Front matter rule.**
- Each line is `key: value`.
- A value that isn't a scalar is one-line JSON, which is also valid YAML flow syntax.
- The parser is about 40 lines (`json.loads` on each value), with no YAML library.
- Long snippet arrays get their own keys, so `cat` stays readable.

`threads/T-003-lib-i18n-loader.md`. The paths are illustrative; `lib/i18n` does not exist in studio-i18n.
````markdown
---
id: T-003
status: resolved
path: lib/i18n/loader.go
side: new
lines: [42, 43]
commit: be514a325
dirty: false
snippet: ["\tfor _, f := range files {", "\t\tdata, _ := os.ReadFile(f)"]
before: ["func Load(dir string) (*Catalog, error) {", "\tfiles, err := filepath.Glob(dir + \"/*.json\")", "\tif err != nil { return nil, err }"]
after: ["\t\tvar m map[string]string", "\t\tjson.Unmarshal(data, &m)", "\t}"]
resolution: {"by": "claude", "kind": "code-change", "commit": "worktree", "comment": "c3", "at": "2026-11-30T11:20:04Z"}
claude_session: 0b6f3c1e-8a7d-4c55-9a51-2f1e0c7d9a10
created: 2026-11-30T10:12:31Z
---

```go lib/i18n/loader.go:42-43 @ be514a325  (display copy; front matter is authoritative)
	for _, f := range files {
		data, _ := os.ReadFile(f)
```

## c1 · user · 2026-11-30T10:12:31Z
The ReadFile error is dropped, so a missing locale file silently gives an
empty catalog. Return it.

## c2 · user · 2026-11-30T10:13:00Z [event: sent]

## c3 · claude · 2026-11-30T11:20:04Z [event: resolve] [run: R-0007]
`Load` now wraps and returns the read error; callers in app/api/i18n.go:88
already handle a non-nil error. Uncommitted in the worktree; unverified.
````

| Rule | Detail |
|---|---|
| Comment header | `^## (c\d+) · (\S+) · (\S+Z)( \[(event\|run): [\w-]+\])*$`, matched outside code fences. The body runs to the next header. |
| Escaping | On write, a body line that starts with `## c<digit>` gets a leading backslash; on read, the backslash is removed. Reply text can then never forge a comment. Milestone 1 tests the round trip. |
| Events | `sent`, `resolve`, `reopen`, `ask-answer`, `ask-fix`, `repin`, `late` (a run's reply written before a newer user comment; §3.6). Status is stored in front matter as the current state and echoed as an event for history, as Fossil tickets do. |
| Stored, authoritative | `status` (open or resolved); `resolution` {by user\|claude, kind manual\|code-change\|answered\|wontfix, commit sha\|worktree, comment, at}; the anchor fields; `claude_session` |
| **Derived on read, never stored** | `anchorState` (current, moved, changed, outdated); the current range; `changedSinceComment`; `waitingOn` (user, claude or none, from the last author and the status; bookkeeping comments don't count as the last author: a repin, a late reply, or a resolve or reopen with no body, so undoing a resolve gives the turn back); `intent` (question if the first comment contains `??` or ends with `?`, otherwise change); `sent` (a `sent` event with no answer after it) |
| IDs | `T-NNN` (highest + 1) and `cN`, allocated under the lock |
| Hand edits | Allowed. `vr check` lints them. A file that won't parse, or whose front matter fails the lint (`lines: [10, oops`, `status: opne`), shows as a "broken file" row with the problems; the thread is not dropped, but it is not placed, counted under My turn or Unpinned, verified or written to until it is fixed by hand. |
| Per-viewer state | "Viewed" lives in localStorage, keyed by `(path, patch hash)`. It never goes into the review files. |

### 3.5 Anchoring, outdated and resolve semantics

**Captured at creation** by the CLI or the server, never written by Claude: `path`, `side`, `lines`, `commit` (HEAD), `dirty`, `snippet`, and up to 3 lines of context `before` and `after`. `dirty` is about the range, not the file: lines that no uncommitted change touches are clean even when the file has other edits, and are captured from HEAD in HEAD's line numbers (`src` is the commit; an uncommitted edit above them makes the new thread read "moved from L…" in the worktree view, which is true of its commit). Only a range an uncommitted (staged, unstaged or untracked) change touches is dirty, read from the snapshot tree in the worktree's numbers, and its card says "@ 1b0470f (uncommitted)". (The Fix dirty-file guard stays whole-file: Claude edits the file, not the range.) Old-side anchors capture their text from the merge-base blob. A binary file (git's test: a NUL in the first 8000 bytes) has no lines: its anchor is the whole file, `lines: [1, 1]`, `binary: true`, with an empty snippet and context. It resolves to `current` while the blob is unchanged and to `changed` after, and `vr show --now` says "binary file, no code excerpt". (Threads from before this rule hold raw bytes as their snippet; they resolve the same way, and the bytes never reach the thread file's display copy, the terminal or Claude's prompt.)

**`resolve(anchor, target)`** lives in `anchor.py`, about 120 lines with table-driven tests. The target is the `snapshot()` tree, or a commit for the HEAD and commit views.

| Step | Test | Result |
|---|---|---|
| 0 Rename | The path is missing, so read `git diff -M --name-status <commit> <target>` | Continue with the new path, or go to step 4 if there was no rename |
| 1 Same place | The target lines at `[start..end]` equal `snippet` (compared after rstrip, then after normalizing whitespace) | `current` |
| 2 Hunk shift | Parse each `@@ -a,b +c,d @@` header from `git diff --histogram -U0 <commit> <target> -- path`, as Gerrit does. A range outside every hunk shifts by the running offset and is then checked against the snippet. | `current`, or `moved` if the lines changed number |
| 3 Edited in place | Both the `before` and `after` context are found, with a gap of at most 3 × len(snippet) between them | `changed`; the thread re-attaches to the gap, so **now** has something to show |
| 4 Not found | | `outdated`: it has no line in the diff; it stays in the panel and in its file's thread count. Its card shows `snippet` labelled "@ 3648867 · L31" under **As written**, and the nearest current code under **Now**. |

- Old-side anchors resolve against the current merge-base and are almost always `current`.
- Results are cached in memory, keyed by (thread, target content hash). Viewing a thread writes nothing.
- vr logs how threads land (current, moved, changed, outdated). Any later step, such as moved-block search or fuzzy matching (§4), then has evidence behind it.

**Pin states** (`pin.py`, added 2026-12-01). The anchor states above say where a thread sits in the diff being viewed. The pin state says whether it still sits on the branch, and drives the panel. It is computed against the live code: the worktree for new-side threads, the merge-base for old-side ones. "In history" means the commit the thread's code was read from (`pin.depends_on`) is an ancestor of HEAD: `commit` for a clean new-side thread; the merge-base (`src`) for an old-side one, which amending or rebasing the branch leaves alone; and none for a thread on dirty, staged or untracked lines, whose code was never in a commit, so only its code decides (pinned or outdated). An amend of HEAD therefore orphans only the threads written on clean lines of HEAD.

| Pin | Rule | Ways out |
|---|---|---|
| `pinned` | In history; anchor `current` or `moved` | none needed |
| `outdated` | In history; anchor `changed`, or the lines were removed. The reason tells the cases apart: lines changed, lines removed or rewritten while the file is still there, or the file deleted. `vr show --now` (and so every Claude prompt) says the same, and for removed lines shows the code now around where they were. | Resolve as fixed, Verify, repin (with a new question), Clear |
| `orphan` | Not in history (rebase, amend); the code is found | Repin: automatic when the code is the same or at least 80% similar (difflib), else Claude triage or you |
| `lost` | Not in history; the code is not found | Clear (the usual end), or triage / repin to lines you pick |

- **Each way out needs its pin state** (`pin.NEEDS`; the server reports what applies per thread in `can`): Verify only an `outdated` thread, triage only an `orphan` or `lost` one, Clear any of the three, never a `pinned` one (resolve that instead). The card offers only what applies; a key (`av`, `at`, `dd`) on any other thread toasts why, and the server refuses it (409) whatever sent it, so no stale page or key queues a paid run whose verdict would resolve or discard a thread it doesn't fit.
- **One rule per action.** The server decides what a thread allows now (`server.why_not`: a run on it, its status, its pin state, pins held mid-rebase, Send's turn rule, Ask's mode rules) and sends it with every thread as `can: {action: null | why not}`. The route refuses (409) exactly what `can` refuses, with the same sentence, so the page need not re-derive any of it: it disables a button or toasts a key with `can[action]`.
- **Repin** re-captures the anchor at the given lines on HEAD and appends a `repin` event comment naming the old and new location with 7-character shas and "(uncommitted)" when the lines are dirty: "Repinned: limiter.go:61-66 @ 1b0470f → limiter.go:63-68 @ 1b0470f (uncommitted)". A repin in place (same lines, same commit) says "Repinned to the code now at …", since only the code under it changed. A repin of the same code on the same lines that only moves it to a rewritten commit (what Update does after an amend) has no text and the card doesn't show it. A repin does not change whose turn it is. A resolved orphan's card reads its anchor state, not "orphan": its code is still there and nothing repins it.
- **Clear** resolves as `discarded`. It shows under Resolved, and reopen brings the thread back: the card's Clear and **Clear N lost** (one `POST /api/threads/clear-lost`) both toast with **Reopen**. `vr discard` and `vr resolve --kind discarded` follow the same pin rule as the server (`pin.why_not_discard`).
- **Update** (the box's button, Space u): first repin every orphan that needs no judgement (`POST /api/threads/repin-auto`), then one **triage** job per remaining orphan or lost thread (outdated ones are Verify's). Triage is read-only and answers `repin` (with path and lines), `discard` or `keep`, always with a reply saying why. It never resolves. It skips threads Claude answered last or that already have a job.
- **One at a time.** Update, Clear N lost, Verify N changed and Send N each ignore a second click or key while they run, their button disabled until it ends; each toasts its successes once and its failures once ("Could not clear: T-002: disk full"), never a success it didn't have.
- **Resolving comes last.** It is the separate Verify step below, because it is the slow, judgement-heavy part and you can usually do it yourself with one click.

**Resolving by updating code.** This is Critic's `addressed` state, kept behind a decision by you or Claude:

1. When a thread is open, its state is not `current`, and the code changed after the last comment, the card shows **⚠ code changed, resolve?** next to the as written | now diff.
2. The suggested commit is the first commit on HEAD's first-parent line after `<commit>` that touched the range, or `worktree` if the change is uncommitted. When `<commit>` is no longer in HEAD's history (an amend or rebase rewrote it) there is no suggestion: walking `<old commit>..HEAD` would start at the base branch's commits the rebase moved under the branch and name one of them.
3. The buttons are **[Resolve as fixed]** and **[Ask Claude to verify]**. The second runs an Answer job asking "does this change address the comment?". **Nothing resolves automatically**, because unrelated edits also move lines.
   **[Verify N changed with Claude]** in the panel footer (Space a) does the same for every outdated thread at once: one verify job each, queued one at a time. It skips threads Claude answered last or that already have a job running. Claude resolves the ones the code addresses and replies on the rest, so you still see every verdict.
4. Either of you may resolve any thread. A thread Claude resolved gets its own chip, shows under the By Claude filter, and can be reopened with one click.

### 3.6 Claude integration

**Contract.** The thread file is the shared surface. `vr show T-003 --now` prints the thread file plus the code as it is now: the resolved range ±10 lines, and its anchor state. `claude -p`, `/v:review` and the UI all see exactly that text.

**CLI.** Every verb accepts `--json`, and every write goes through the lock.

```
vr open [wt] | vr serve | vr status | vr stop
vr list [--open|--sent|--mine] [--wt PATH]
vr show T-003 [--now]
vr comment --path P --lines 42-47 [--side old] --body -
vr reply T-003 --body -
vr resolve T-003 --kind answered|code-change|wontfix|manual [--commit sha|worktree] [--body -]
vr reopen T-003 [--body -]
vr ask T-003 --mode answer|fix         # queue a headless job (the UI button calls the same function)
vr check | vr restore <key>
# every write verb: [--as user|claude]
```

**Authorship.**
- The server never reads the environment. UI actions are written as `user` and job results as `claude`, passed explicitly.
- The CLI defaults to `claude` when `$CLAUDECODE=1` and to `user` otherwise. `--as` overrides the default.
- Both rules are needed because `$CLAUDECODE` is inherited by child processes, including a server or terminal started from Claude's Bash tool.
- A comment by Claude records `$CLAUDE_CODE_SESSION_ID` in `claude_session` if that field is empty.

**A. The Ask Claude button (headless).**
- The UI offers Answer and Fix. Answer is the default, and it is the only option when the thread's intent is a question.
- Mentioning `@claude` does not trigger a run, because that would spend money by surprise.

```
nice -n 10 claude -p "$(vr show T-003 --now)

$MODE_INSTRUCTIONS" \
  --output-format stream-json --verbose --include-partial-messages \
  --append-system-prompt-file /opt/verse/plugins/v/vr-ui/claude-rules.md \
  --json-schema '{"type":"object","required":["reply","action"],"properties":{
     "reply":{"type":"string"},"action":{"enum":["answer","edit","wontfix","need-input"]},
     "resolve":{"type":"boolean"},"files_changed":{"type":"array","items":{"type":"string"}}}}' \
  --max-turns 15 [--resume <claude_job_session>] \
  --permission-mode dontAsk \
  --disallowedTools "Bash(git diff *--output*),Bash(git log *--output*),Bash(git show *--output*)"
# READ = Read,Grep,Glob,Bash(git diff *),Bash(git log *),Bash(git show *),Bash(git status),Bash(git status *),
#        Bash(git ls-files *),Bash(git ls-tree *),Bash(git grep *),Bash(git blame *),Bash(ls),Bash(ls *),Bash(file *),Bash(head *),Bash(wc *)
# Answer, Verify, Triage: --allowedTools "READ,Bash(vr show *)"
# Fix:    --allowedTools "READ,Edit,Write,Bash(gofmt *)"
#         and also disallows Edit/Write under <wt>/project/reviews/
```

- **No budget cap** (D7). `claude -p` runs on the claude.ai subscription, so `total_cost_usd` is an API-price estimate, not a charge. `--max-turns 15` is the only cap.
- **Permission mode.** Every mode uses `dontAsk`, which denies what is neither on the allowlist nor auto-approved by Claude Code itself. The allowlist is not the whole boundary: under `dontAsk`, Claude Code still runs the Bash commands it classifies as read-only without a rule, compound ones included (real Answer and Fix runs used `cat`, `ls`, `grep` and `git status` with no denials). Later real Answer runs (T-009, T-007) had compound commands denied whole because one part (`file`, `ls`, `head`, `git ls-tree`) wasn't listed, and the reply gave up; so the natural read-only commands are listed (`runner.READ_CMDS`), and `claude-rules.md` asks for one command per call and says a denial is no reason to give up. What `dontAsk` keeps out is everything that writes, other than the listed `Edit` and `Write` in Fix. The deny rules win over the allow rules, so `git diff/log/show --output=FILE` is refused in every mode. Fix mode does not use `acceptEdits`: that mode also auto-approves `mkdir`, `touch`, `rm`, `rmdir`, `mv`, `cp` and `sed` inside the working directory, even wrapped in `nice` or `timeout`, so Fix could delete or move files the allowlist never names.
- **To verify in milestone 0.** These flags appear in the docs and in `claude --help` v2.1.332, but a reviewer's `--help` output did not show `--max-turns` or `--append-system-prompt-file` as top-level flags. Milestone 0 smoke-tests this exact command line and records:
  - that `dontAsk` permits listed `Edit` and `Write` calls,
  - the real `structured_output` field name in stream-json.

  Fallback: use `--append-system-prompt "$(cat claude-rules.md)"`. (Milestone 0 found every flag accepted.)

| Concern | Behavior |
|---|---|
| Working directory and context | cwd is the worktree, so zen's CLAUDE.md and the `ed:*` skills apply. Never use `--bare`: it skips CLAUDE.md, hooks, plugins, MCP and skill auto-discovery, and it needs an API key because it never reads OAuth or the keychain. Never use bypassPermissions. |
| Queue | One job at a time across every worktree, because the 12G of RAM is shared with the stack. Job state reaches the browser over SSE, and every page gets every worktree's job state changes (another worktree's text and tool deltas stay with it). The header job bar shows the running job (else the oldest queued) with "+N queued" counting the jobs behind it; when the running job belongs to another worktree it is named with that worktree, so a job queued here has a visible cause, and its Stop works from here. The bar relabels once the job's thread or mode is known (a stream delta can create the job before the job list says what it is). |
| Streaming | The NDJSON stream is relayed over SSE: text deltas, plus `tool_use` events shown as chips. Under `--json-schema` the reply arrives as the `StructuredOutput` tool's input, streamed as `input_json_delta`; the runner decodes its `reply` string as it grows (`ReplyScanner`) and relays that too, after any plain text, so a real run's bubble fills while Claude writes, and a stopped run keeps its partial text. A call the permission rules denied (an error `tool_result` in Claude Code's refusal words, or a `permission_denials` entry with its `tool_use_id`) turns its chip red. The `result` event is identified by its `type`. |
| Replies during a run | A run reads the thread when it starts, so while it runs the card's Reply is disabled (the box keeps its text) and the server refuses a reply (409, "Claude is answering T-009; reply when the run ends"; the verb follows the run's mode: fixing, verifying, triaging, and "about to fix" and so on while queued, `runner.doing`, sent as each job's `doing`). A queued job hasn't read the thread yet, so replies are fine until it starts. Resolving, clearing and sending wait for any run, queued or running ("Claude is about to answer T-009; resolve it when the run ends"): the run would answer a closed or handed-off thread. The 409 carries the job id, so the card drops the error when that run ends; the status line reads "T-009 · Claude running" (or queued) and hints only what still applies. A queued job re-checks the ask rules when it starts (the thread may have been resolved meanwhile) and fails with the reason. A thread resolved during the run anyway (the CLI) keeps it resolved: the reply posts with a line saying so and changes nothing. A comment that gets in anyway (the CLI) makes the reply **late**: it posts with a `late` event ("Before your reply" chip) and a line naming the comment it didn't see, resolves, repins and discards nothing, and doesn't take the turn (store.derive skips it), so the thread still waits on Claude. |
| Stop | The Stop button sends SIGINT. |
| Write-back | The server appends `## cN · claude … [run: R-n]` from `structured_output.reply`, written as `claude`, and stores `session_id`. If `resolve` is true, it writes a resolution with `by: claude` and commit `worktree`. The reply shows `total_cost_usd`, `num_turns` and `permission_denials`. A Fix reply is marked unverified, and a finished Fix lists the files it changed ("Edited 2 files: …") with a **Show since Claude** button. |
| What a run may ask | Ask Claude is for open threads only: the Ask menu hides on a resolved thread (reopen first). Fix is refused on a question, on deleted lines (old side) and when the file is gone (`pin.info`'s `fileExists`, so the page disables Fix with the reason too); the reasons state the fact, and the page adds "aa asks for an answer" only when Answer applies; Verify and triage follow the pin rules (§3.5). `runner.why_not_ask` is the server's check; it reaches the page as each thread's `can` (`model.whyNot` reads it, adding the page's own rule that Answer waits on your turn), which disables the Ask items with the reason as their tooltip. |
| Failure | If `structured_output` is missing, the raw `result` text is posted with `action: need-input` ("No structured reply; raw output: …"); a structured reply whose text is empty posts "(Claude returned an empty reply.)" instead, and no text at all "(Claude returned no reply.)". A nonzero exit, the turn cap or an OOM kill shows a red job line and appends no comment. The line leads with a sentence (`runner.FAIL_TEXT`: "Stopped at the 15-turn cap; nothing was posted. Ask again or narrow the question.", "The claude process exited with status 3."; a claude that can't be started, which `nice` reports as exit 127 or 126, reads "Claude Code could not be started: /path/claude was not found (check VR_CLAUDE or PATH); nothing was posted.") and then the stderr tail. Only non-empty text deltas go out on the event stream. The raw stream is kept in `runs/R-n.jsonl`. |
| Dirty-file guard | Fix mode is refused when the anchored file has uncommitted edits Claude didn't make, unless you click an inline **Fix anyway** (the viewer can't show `confirm()`). A file counts as Claude's only when it was clean (or Claude's) before the run: a forced Fix on top of your edits leaves the file unmarked, so your uncommitted code stays guarded. Before each Fix job the server takes a `snapshot()` tree to drive the "since Claude" view. |
| No checks, no commits | Headless Fix only edits the worktree and may run `gofmt`. It runs no builds or tests, so it can't break the iron rules on memory and scope. Verification and commits stay with you or the terminal session, under the `ed:check` and `ed:git` rules. |

`claude-rules.md` says:
- Answer exactly what was asked.
- A question gets an answer, not an edit.
- In Fix mode, make the smallest edit. You may run `gofmt` on the files you touched. Do not build, test or commit. Say in the reply that the change is unverified.
- Set `resolve` only when the code now does what was asked, or the question is fully answered.
- The working directory is already the worktree: run one command per Bash call, as it is, never prefixed with `cd …;` or chained (each part is checked on its own, so one unlisted part denies the call). A denied command is no reason to give up: use Read, Grep or Glob instead.

**B. `/v:review` in the terminal.**
```
---
name: review
description: Address open review threads from vr (the branch review page), or review this branch and leave threads.
allowed-tools: Bash(vr *), Bash(git diff *), Bash(git log *), Bash(git show *), Read, Grep, Glob
---
Threads sent to you first, then the other open threads:
!`vr list --open --json`
```
- **Address** (the default).
  - Work through the threads, `sent` ones first, running `vr show T --now` on each.
  - If the intent is a question, reply.
  - Otherwise make the fix, run the scoped `ed:check` recipes (this interactive session follows the iron rules), then `vr reply`. When the fix is done, run `vr resolve --kind code-change --commit worktree|<sha>`.
  - If you disagree, reply with your reasons. Use `--kind wontfix` only with an explanation.
  - Never resolve a user's change request without a code change or a wontfix note. Never skip a thread silently.
- **Review** (`/v:review review`). Read `git diff --merge-base ed/develop` and open at most about 10 threads with `vr comment`. Summarize in the terminal. Resolve nothing.
- Line numbers refer to the file on disk (the new side). Write through `vr`, never with the Edit tool on thread files.

**"Send N to Claude"** appends `[event: sent]` to the open threads waiting on Claude (not the ones where it is your turn), so `/v:review` handles them first. Waking an idle terminal session is deferred (§4).

### 3.7 Concurrency

| Writer | Path |
|---|---|
| Server (UI actions, job results) | `store.apply(op, author)` |
| `vr` CLI (you, terminal Claude, headless Claude) | `store.apply(op, author)` directly; no HTTP needed |
| Hand edits | Allowed; the mtime watch reparses them and `vr check` lints them |

`store.apply`:
1. Take an `fcntl.flock` on `$(git rev-parse --git-common-dir)/vr.lock`. This differs on purpose from v-kb, which locks per worktree (`--absolute-git-dir`). One shared lock covers every worktree's reviews and the shared archive.
2. Re-read the file and apply one small operation: create a thread, append a comment, set the status or resolution, or append an event.
3. Write a temp file in the same directory, `fsync` it, then `os.replace` it over the original.
4. Mirror the file to the archive and release the lock.

Each change is an operation rather than a whole-document replace, so if the file changed underneath, the operation is simply applied again to the new content. Derived state is never written, so viewing never writes. The queue serializes Claude jobs.

The race that remains is your editor, or Claude's Edit tool, writing a thread file while vr appends to it. The skill tells Claude to use the CLI.

---

## 4. Out of v1, and the path to LSP, references and a dependency graph

| Deferred | Why | Path |
|---|---|---|
| **Go-to-definition and hover** | gopls and the TS/Vue language servers use a lot of memory in a 12G verse. It is crit's most-requested feature. | `@pierre/diffs` `onTokenClick` already yields `{lineNumber, lineCharStart, side}`. Add `/api/def`, which calls `gopls -remote=auto definition file:line:col` and so shares the `ed:lsp` daemon ([daemon docs](https://github.com/golang/tools/blob/master/gopls/doc/daemon.md)), or vue-language-server. New side only, started on demand. |
| **Find references** | Same as above | `/api/refs` through the same bridge, with results in a popover |
| **Dependency graph** | Not needed to review | `go list -deps -json` scoped to the touched packages, or a SCIP index built on request with [`scip-go`](https://github.com/sourcegraph/scip-go) or [`scip-typescript`](https://github.com/sourcegraph/scip-typescript) ([SCIP](https://github.com/scip-code/scip)) |
| Moved-block search, fuzzy or difflib anchoring, symbol-scoped tie-breaks, moves across files | Wait for the anchor-state metrics | Moved block: search for the exact normalized snippet, pick the occurrence nearest the predicted line, and break ties on matching context. Fuzzy: a ratio of at least 0.75 over context-weighted windows. |
| Snapshot refs, generation chains that survive a rebase, patch-id links | `ed/develop` moves only when the human pushes the hub in | `refs/vr/<key>/<n>` via `commit-tree` |
| Show the commit that later absorbed a `commit: worktree` resolution | Polish | On read, look for the first commit after the resolution time that touched the range |
| A mod that wakes the idle terminal session | v1 has the `sent` flag | A mod polls `/api/waiting` and calls `$.prompt.submit('/v:review')`, with `$.ui.status` showing "vr: N waiting" (the nikophil pattern) |
| MCP server, channels | The CLI is enough, and channels are a research preview | Add a stdio `.mcp.json` only if the CLI proves clumsy |
| Claude committing fixes, `Review-Thread:` trailers | History stays yours, and trailers clash with zen's finalize step | Make it a per-review opt-in |
| Severity tags, a review verdict file, "Address all", suggestion blocks, export to Markdown, multiple reviewers | Polish | |

---

## 5. Risks and open questions for you

1. **Placement.** Should `vr` go inside the existing v plugin (`/opt/verse/plugins/v/bin/vr` plus `/v:review`, with `reviews` added to v-kb's `PROJECT_DIRS`), or become a sibling plugin (`/vr:*`)? Inside v is the default: no new plugin and no verse.toml edit. It will be checked with `verse:modify` first.
2. **Exposure.** Is binding `0.0.0.0:4800` on `$VERSE_HOSTNAME`, protected by a token cookie and a Host and Origin allowlist, acceptable? The server can start Claude with edit rights. The alternative is binding to localhost and using a tunnel, which is less convenient.
3. **Can Claude resolve your threads?** The default is yes, as the brief allows. Every such thread is visible under the By Claude filter and reopens with one click. Or should Claude resolve only threads it opened, while your threads stop at a suggested resolution?
4. **Fix mode never commits, and headless Fix is unverified.** Is "edits the worktree; you verify and commit" right? Or do you want an opt-in where Claude commits each fix following the zen message rules?
5. **Where reviews live.** Is a git-ignored `project/reviews/` plus a mirror in the home directory enough? Or should reviews optionally be committed or exported, for example into a PR description or the project notes?
6. **Loading `@pierre/diffs` from jsDelivr.** Is an external, exactly pinned load into the Mac browser acceptable? The fallback is a committed, prebuilt bundle in the verse repo (size unmeasured). Below that, a read-only diff2html view, which loses the inline comment API.

Smaller risks, already mitigated:
- Anchors on duplicated blocks, such as repeated `if err != nil`, may attach to the wrong copy. Mitigation: the hunk shift runs first, and the moved, changed and outdated states are always shown.
- `@pierre/diffs` changes its API between minor versions (it did in 1.6.0). Mitigation: an exact version pin.
- Heavy diffs. Mitigation: lazy rendering and collapsing large files.
- Cost and RAM. Mitigation: a queue of one, `nice`, a turn cap (no budget cap, D7), and no builds in headless jobs.

---

## 6. Build plan

Each milestone ends with something you can check.

| # | Milestone | Verified by |
|---|---|---|
| 0 | Check placement with `verse:modify`. Check that the Mac can reach the verse: run `python3 -m http.server 4800`, then open `$VERSE_HOSTNAME:4800`. Load `@pierre/diffs@1.6.4` from jsDelivr and confirm that `FileDiff`, `lineAnnotations`, `enableLineSelection` and `onTokenClick` work and that grammar chunks load. Smoke-test the exact `claude -p` command line from §3.6 and record the real flags and field names. | A page on the Mac renders one hard-coded diff; one Answer run and one Fix run succeed in a scratch repo |
| 1 | `store.py`: parse and dump front matter and comment headers, escape body lines, flock, atomic write, ID allocation, archive mirror, `vr check` | `python3 -m unittest` round-trips fixture files, including a body line that starts with `## c4 ·`; two writers running in parallel lose nothing |
| 2 | `gitx.snapshot()` and `anchor.py` steps 0–4, written test-first against temp git repos. Cases: line inserted above, edit in place, delete, rename, duplicate block, worktree-only edit, untracked file, old side. | A table-driven test asserts the state and range for each case; the real index is unchanged after `snapshot()` |
| 3 | CLI verbs (comment, reply, resolve, reopen, list, show `--now`, restore, status, stop) with `--json` and `--as`, plus `reviews` in v-kb's `PROJECT_DIRS` | Run by hand on the studio-i18n worktree; the files read cleanly with `cat`; `v-kb start` doesn't flag `reviews/` |
| 4 | Server: auth middleware, `/api/worktrees`, `/api/diff` (worktree via `snapshot()`, HEAD, a commit or range), `/api/log`, `/api/file`, thread routes with derived state, SSE from the stat watch, `vr open` with a pidfile and a liveness check | curl without the cookie gets 401 and with it gets JSON; touching a thread file emits an SSE event; a stale pidfile is replaced |
| 5 | UI: three panes, lazy `FileDiff`s, thread cards via `renderAnnotation`, gutter "+" and drag to comment, conversation panel with five filters, as written \| now, viewed checkboxes, commit list, keys | Screenshot from the Mac: comment on a range, see it inline and in the panel, reload and it persists |
| 6 | Claude runner: queue of one, Answer and Fix presets, streaming over SSE, Stop, structured output plus the raw-text fallback, `--resume`, cost chip, unverified label, dirty-file guard, the "since Claude" compare | Answer a question thread; Fix a trivial change, including one new file, and see it under "since Claude"; Stop a run mid-flight; trigger the guard |
| 7 | `/v:review` skill (address and review modes), "Send open to Claude", `claude-rules.md` | In the terminal, `/v:review` addresses a sent thread and the browser updates live |
| 8 | Use it for real on studio-i18n (46 files, +3093/-437) for a few days: 5 comments, 2 Asks, 1 fix from the terminal, then edits that move code | No thread lost; the anchor-state distribution is logged; server RSS measured (target under 60 MB); only one job ran at a time |

---

## Review notes

- Critic 1, alternative `.vr/` location: not taken. Adding `reviews` to `PROJECT_DIRS` keeps reviews with the other project notes, as the brief asks.
- Critic 3, listing the scoped `ed:check` recipes as Bash patterns: rejected in favor of the simpler option, where headless Fix runs no checks and is labeled unverified.
- Critic 4, a memory-cap wrapper for jobs: rejected, because headless Fix no longer builds or tests and `claude` itself is small. OOM exits are still reported as failed jobs.
- Critic 4, a lock that stops a headless Fix while terminal `/v:review` is fixing: rejected for v1. It needs the skill to cooperate with a lock, and the dirty-file guard already catches the common collision.
- Critic 7, dropping the archive mirror and `vr restore`: rejected. Git has no hook that runs before `git worktree remove`, and losing a review is worse than a one-way copy that can lag.
- Critic 7, dropping `runs/*.jsonl`: rejected. The raw stream is the only record of what a failed or odd run did, which serves visibility.
- Critic 7, deferring "since Claude": rejected. It already ships with Fix in milestone 6 and costs one stored tree sha.
- Critic 7, filters cut to four: partly taken. By Claude stays, because Claude may resolve your threads and that needs to be visible.
- Critic 7, dropping anchor step "edited in place": rejected. Without it, the main resolve-by-code case turns into an outdated ghost with nothing to show under **now**. Only moved-block search was deferred.
- Critic 10, showing the commit that later absorbed a `worktree` resolution: deferred to §4 as polish.
- The harness flagged a "bypass-permissions" pattern. The only match is this document's own rule "Never use bypassPermissions", a prohibition that matches the docs; there is no instruction in it.