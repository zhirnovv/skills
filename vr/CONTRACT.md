# vr module contract

Public APIs of the `vr` package. Keep this current when adding or changing a
public function, CLI verb or HTTP route. Python 3.12 stdlib only.

Conventions: `wt` is any path inside a git worktree. Line ranges are
`[start, end]`, 1-based and inclusive. `"worktree"` (`gitx.WORKTREE`) is a
pseudo-rev that every gitx/anchor function taking a rev turns into a
`snapshot()` tree. Env: `VR_BASE` (base ref, default `ed/develop`),
`VR_ARCHIVE_DIR` (archive root, default `~/.local/share/vr/archive`).

## vr/gitx.py

All git calls run with `GIT_OPTIONAL_LOCKS=0`; nothing changes a worktree's index, HEAD or refs.

| Function | Description |
|---|---|
| `GitError(Exception)` | Raised when git exits nonzero; `.code`, `.stderr`. |
| `run(wt, args, *, env=None, input=None, check=True, text=True) -> str` | Run `git args` in wt and return stdout. |
| `ok(wt, args) -> bool` | True when the git command exits 0. |
| `toplevel(wt) -> str` | Absolute worktree root. |
| `git_common_dir(wt) -> str` | Absolute git common dir (shared by all worktrees). |
| `git_path(wt, name) -> str` | Absolute per-worktree git path (`index`, `HEAD`, ...). |
| `list_worktrees(repo) -> [{path, head, branch, detached, bare}]` | `git worktree list --porcelain`; `branch` is short (`refs/heads/` stripped) or None. |
| `repo_state(wt) -> {op, branch, unmerged} \| None` | The operation stopped half way in wt, read from its git dir: `op` is `rebase` (`rebase-merge/`, `rebase-apply/rebasing`), `am`, `merge` (`MERGE_HEAD`), `cherry-pick`, `revert`, or `conflict` (unmerged index entries with no operation file); `branch` is the branch a rebase rewrites (else None); `unmerged` the sorted paths with conflict stages (`ls-files -u`). None when nothing is in progress. |
| `current_branch(wt) -> str \| None` | Short branch name; None when detached. |
| `rev_parse(wt, rev) -> str` | Full sha of a commit/tree/blob rev; GitError if unknown. |
| `commit_sha(wt, rev) -> str` | Full sha of the commit rev names (`rev^{commit}`); GitError if it names none. |
| `is_ancestor(wt, a, b) -> bool` | `merge-base --is-ancestor a b`, cached in memory when both are full shas (a commit's history never changes). |
| `on_branch(wt, sha, base, head_rev="HEAD") -> bool` | sha is in base..head_rev: reachable from head_rev and not from base (None: reachable is enough). The commits view and thread creation keep to it. Pass a head sha to hit `is_ancestor`'s cache. |
| `short(sha) -> str` | The 7-character form (`''` for None). |
| `head(wt) -> str \| None` | HEAD sha; None in a repo with no commits. |
| `exists(wt, rev) -> bool` | Object exists. |
| `base_ref() -> str` | `$VR_BASE` or `ed/develop`. |
| `merge_base(wt, base=None, head_rev="HEAD") -> str \| None` | Merge-base with base (default `base_ref()`); falls back to HEAD's root commit when the ref is missing or unrelated. |
| `base_found(wt, base=None, head_rev="HEAD") -> bool` | False when `merge_base` fell back to the root commit. |
| `merge_base_found(wt, base=None, head_rev="HEAD") -> (sha \| None, bool)` | Both of the above from one `merge-base` call. |
| `snapshot(wt) -> str` | Tree sha of the working tree incl. untracked files (.gitignore applies), built on a temp copy of the index. Real index untouched. |
| `resolve_rev(wt, rev) -> str` | `"worktree"` -> `snapshot()`, else rev unchanged. |
| `show_file(wt, rev, path) -> str \| None` | File text at a commit or tree; None if absent. |
| `blob_id(wt, rev, path) -> str \| None` | Blob sha of path at a commit or tree; None if absent (or rev is None). |
| `is_binary(text) -> bool` | git's test: a NUL in the first 8000 characters (`show_file` keeps NULs). |
| `diff(wt, a, b, paths=None, context=3, extra=()) -> str` | Unified diff a..b with `-M`; either side may be `"worktree"`. |
| `name_status(wt, a, b, paths=None) -> [{status, path, old_path, score}]` | `--name-status -M`; status is the letter (`A M D R T`; `C` only if a caller adds copy detection, vr never does), `old_path`/`score` set for R/C. |
| `log(wt, base, head_rev="HEAD") -> [{sha, short, subject, author, date}]` | Commits base..head, newest first (`date` is ISO author date). |
| `commits_touching(wt, a, b, path) -> [sha]` | Commits in a..b touching path, oldest first. |
| `hunks(wt, a, b, old_path, new_path=None) -> [(old_start, old_len, new_start, new_len)]` | `--histogram -U0` hunk headers for one file. |
| `file_differs(wt, rev, path, at_rev=False) -> bool` | Working-tree file differs from path at rev (`at_rev`: its text there, when the caller has read it). |
| `line_counts(wt, rev, paths) -> {path: int}` | Line count of each path's blob at rev (commit, tree or `"worktree"`), from one `cat-file --batch`; a last line without a newline counts; paths missing at rev (or holding a newline) are left out. |

## vr/anchor.py

Anchor dict (stored in the thread's front matter):

```
{path, side: "new"|"old", lines: [s, e], commit: HEAD sha at capture,
 dirty: bool, src: rev the snippet was read from, snippet: [str],
 before: [str] (<=3), after: [str] (<=3)}
```

`src` is HEAD's commit for a clean new-side file, the `snapshot()` tree when
the file was dirty or untracked, the merge-base for old-side anchors. If
`src` has been garbage-collected, `commit` is used instead.

Anchor states: `current` (same text, same lines), `moved` (same text,
different lines), `changed` (text edited; `lines` is the range between the
before/after context), `outdated` (not found; `lines` is None).

| Function | Description |
|---|---|
| `capture(wt, path, lines, side="new", *, tree=None, base=None) -> anchor` | Build anchor fields from current code. New side: `dirty` describes the range, not the file. Lines no uncommitted change touches (mapped through the snapshot→HEAD hunks) are captured from HEAD (`src` = the commit, `dirty: false`) in HEAD's line numbers; a range an uncommitted change touches (or an untracked file, or no HEAD) is read from the snapshot tree (`dirty: true`, worktree numbers; pass `tree` to reuse a snapshot); old side reads the merge-base blob (`base` overrides). ValueError on bad range/missing file. A binary file gets a whole-file anchor: `lines [1, 1]`, `binary: true`, empty `snippet`/`before`/`after` (the requested range is ignored). |
| `resolve(wt, anchor, target) -> {state, path, side, lines, target, binary?}` | Locate the anchor in target (commit/tree sha or `"worktree"`). A binary file at target: `lines [1, 1]`, `binary: true`, `current` when its blob equals the source's, else `changed`. Steps: rename (`-M`), hunk shift checked against the snippet, same place, before/after context (gap <= 3x snippet), else outdated. `path` is the possibly-renamed path. Cached in memory by (repo, anchor, target sha). Old-side anchors: pass the current merge-base as target. |
| `suggest_resolving_commit(wt, anchor, head="HEAD", worktree_tree=None, include_worktree=True) -> str \| None` | First commit on head's first-parent line after the anchor's commit whose change overlaps the (tracked) range, as a short sha; `"worktree"` if only the uncommitted change does; None if nothing touched it, or when the anchor's commit is not an ancestor of head (amended or rebased away: no commit is named, never a base-branch one). |
| `clear_cache()` | Drop the resolve cache. |
| `STATS: Counter` | Count of resolved states (for "how threads land" logging). |

## vr/pin.py

| Function | Contract |
|---|---|
| `depends_on(th) -> sha \| None` | The commit th's code was read from: `commit` for a clean new-side anchor, `src` (the merge-base) for an old-side one, None for a dirty/untracked anchor (never orphaned by a rewrite). |
| `info(wt, th, live=None) -> {pin, path, lines, anchorState, repinTo, why, fileExists}` | `pinned`/`outdated` when `depends_on(th)` is an ancestor of HEAD or None (anchor current/moved vs changed/not found), `orphan`/`lost` when not (code found vs not). `fileExists`: the file is at the live target (`cat-file -e`). `repinTo` only for orphans whose code is the same or `similarity >= REPIN_RATIO` (0.8). `live` = `live_targets(wt)`: worktree snapshot (new side), merge-base (old side), head. |
| `pin_of(wt, th, live=None) -> str` | `info(...)["pin"]`; a GitError reads as `lost` (as the server's thread view does). |
| `why_held(wt) -> str` | '' unless `gitx.repo_state(wt)` reports an operation stopped half way: then "a rebase is in progress, so pin states are provisional until it is finished or aborted" ("files are unmerged, so … until they are resolved" for `conflict`). `repin`, `auto_repin`, `why_not_discard`, `runner.why_not_ask` (verify, triage) and `/api/threads/clear-lost` refuse with it. |
| `why_not_discard(wt, th, held=None, p=None) -> str` | '' unless th is open, unbroken and pinned (then `why_not("discard", …)`), or "Not cleared: " + `why_held`; `held` and `p` (th's pin state) are computed when not given. `server.why_not("discard")` and the CLI's `discard` / `resolve --kind discarded` use it. |
| `NEEDS`, `why_not(action, th, p) -> str` | The pin states each action applies to: `verify` outdated; `triage` orphan, lost; `discard` outdated, orphan, lost. `why_not` is '' when `p` fits, else the reason ("T-005 is pinned: verify is for outdated threads (…)", "T-005 is pinned to its code: resolve it instead of clearing it"). The server reports it per thread in `can` (`server.why_not`). |
| `repin(st, th, author, lines=None, path=None, body=None, run=None, held=None)` | `anchor.capture` at lines (default: `info`'s lines) on HEAD, then store op `repin` with a note "Repinned: old → new", each `path:lines @ sha7` plus " (uncommitted)" for a dirty anchor; when the two read the same, "Repinned to the code now at new"; no text at all when only the commit differs (same path, lines, dirty flag and snippet: an amend or rebase). `store.StateError` (a 409 refusal) when there is nowhere to put it (no lines found, `anchor.capture` refuses the range), or "T not repinned: " + `why_held` (`held=""`: the caller checked it). |
| `auto_repin(st, author="user") -> [ids]` | Repins every open orphan with `repinTo`; `store.StateError` "Nothing repinned: " + `why_held` first. |

## vr/store.py

Layout: `<toplevel>/project/reviews/<key>/threads/T-NNN-slug.md` (+ `runs/`),
mirrored to `$VR_ARCHIVE_DIR/<worktree-dir-name>/<key>/threads/`. Key =
branch with `/` -> `__`; when HEAD is detached by a stopped rebase or a
bisect, the branch named in `rebase-merge/head-name`, `rebase-apply/head-name`
or `BISECT_START`; else the worktree dir name. Lock:
`flock` on `<git-common-dir>/vr.lock`.

Thread dict (as returned by `Store.get/list/apply`):

```
{
  # stored (front matter)
  id: "T-001", status: "open"|"resolved",
  path, side, lines, commit, dirty, src, binary?, snippet, before, after,   # anchor (binary only when true)
  resolution?: {by, kind: manual|code-change|answered|wontfix, commit: sha|"worktree"|null, comment: "cN", at},
  claude_session?: str (terminal session that wrote as claude; never resumed),
  claude_job_session?: str (last Ask Claude job's session; the runner --resumes this),
  created: ISO-Z,
  ...any extra hand-written front-matter keys (kept on rewrite),
  comments: [{id: "c1", author: "user"|"claude"|name, at: ISO-Z,
              events: ["sent"|"resolve"|"reopen"|"ask-answer"|"ask-fix"|"repin"|"late"], run: "R-0007"|None, body: str}],
  # runtime / derived, never written
  file: abs path, broken: False,
  lastAuthor: str|None,
  waitingOn: "user"|"claude"|"none",   # none when resolved; else claude unless claude spoke last
                                       # (repins and body-less resolve/reopen events don't count)
  intent: "question"|"change",         # first body has "??" or ends with "?"
  sent: bool,                          # open, and a "sent" event with no claude comment after it
}
```

A file that does not parse is returned as `{id, file, broken: True, error}`
(id from the file name) and is never dropped. Anchor state is NOT part of
the thread dict; callers run `anchor.resolve(wt, thread, target)` on it.

| Function | Description |
|---|---|
| `Store(wt, key=None)` | Review of one worktree. Attrs: `wt`, `key`, `dir`, `threads_dir`, `runs_dir`, `archive_dir`, `lock_path`. |
| `Store.apply(op, author, at=None) -> thread` | The single write path: flock, re-read, apply one op, atomic replace, mirror to archive. `author` matches `[\w.@+-]+`. Raises StoreError; StateError when the op does not apply to the thread as it stands (resolve on a resolved thread, reopen on an open one). Ops below. |
| `Store.list() -> [thread]` | All threads sorted by id, broken rows included. |
| `Store.get(tid) -> thread \| None` | One thread (may be a broken row). |
| `Store.path_of(tid) -> str \| None` | File of a thread. |
| `Store.read_file(path) -> thread` | Parse one file. A broken row `{id, file, broken: True, error, problems}` when it does not parse or `lint` finds problems (bad lines, status, side, resolution…): nothing downstream trusts a field that failed the lint, and `apply` refuses to write it. |
| `Store.check() -> [{id, file, problems: [str]}]` | Every file's problems (`vr check`): the broken row's `problems`, plus a file name / id mismatch and duplicate ids; empty when clean. |
| `Store.restore(overwrite=False) -> [tid]` | Copy archived files back into threads/ (`vr restore`). |
| `Store.lock()` | Context manager holding the flock. Reentrant within a thread (a depth count per lock path), so a caller can hold it across a read, a check and `apply` calls (e.g. `r_send_open`, `r_sent`). |
| `open_store(wt, key=None) -> Store` | Same as `Store(...)`. |
| `review_key(wt) -> str` | Review key for the worktree. |
| `Store.other_reviews() -> [{key, branch, threads}]` | The worktree's other review folders (other branches) holding thread files, by key; `branch` is the key with `__` read back as `/`; `threads` counts files. |
| `archive_root() -> str` | `$VR_ARCHIVE_DIR` or `~/.local/share/vr/archive`. |
| `parse_thread(text) -> dict` / `dump_thread(th) -> str` | File <-> dict (no derived fields). ParseError on bad input. |
| `derive(th) -> th` | Add lastAuthor/waitingOn/intent/sent in place. lastAuthor skips bookkeeping comments: a repin, a `late` reply (runner write-back after a newer user comment), or a resolve/reopen event with no body (so resolve + reopen restores the turn); a bare `sent` is a handoff and counts. `dump_thread` writes no display copy of a binary snippet. |
| `why_not_send(th) -> str`, `can_send(th) -> bool` | Why "Send to Claude" doesn't apply ('' when it does): open, not broken, not sent, not waiting on the user. `server.why_not("send")` adds the run check. |
| `lint(th) -> [str]` | Problems in a parsed thread. |
| `escape_body(s)` / `unescape_body(s)` | Backslash-escape body lines matching `^\\*## c\d`. |
| `dump_value(v)` / `parse_value(s)` | Front-matter value: plain scalar when unambiguous, else one-line JSON. |
| `atomic_write(path, text)` | Temp file in same dir, fsync, `os.replace`. |
| `slugify(path) -> str`, `now_iso() -> str` | Helpers. |
| `StoreError`, `ParseError(StoreError)`, `StateError(StoreError)` | Errors. `StateError(msg, data=None)` is the one refusal type (the op or action doesn't apply to the thread as it stands: store ops, `server.why_not`, `pin.repin`/`auto_repin`, `runner.enqueue`); the server answers 409 with `{error: msg, **data}`. |
| Constants | `EVENTS`, `STATUSES`, `RES_KINDS`, `HEADER_RE`. |

`apply` ops (`{"op": ..., ...}`); every op may also carry `claude_session`
(set only if the thread has none):

| op | Fields | Effect |
|---|---|---|
| `create` | `body`, and `anchor` (from `anchor.capture`) or bare `path`, `lines`, `side`; `events?`, `run?` | New `T-NNN` (highest in threads/ and archive + 1), status open, comment c1. |
| `comment` | `thread`, `body` (non-empty), `events?`, `run?` | Append a comment. |
| `event` | `thread`, `event`, `body?`, `run?` | Append a comment carrying one event (e.g. `sent`, `ask-fix`). |
| `resolve` | `thread`, `kind` (default manual), `commit?`, `body?`, `run?` | status resolved, resolution {by: author, kind, commit, comment, at}, `[event: resolve]`. StateError if already resolved. |
| `reopen` | `thread`, `body?` | status open, resolution removed, `[event: reopen]`. StateError if already open. |
| `repin` | `thread`, `anchor` (from `anchor.capture`), `body?`, `run?` | Replace the anchor fields; append `[event: repin]`. Repin comments don't count toward `waitingOn`. |
| `set` | `thread`, `fields` (`claude_session`, `claude_job_session`; value None removes it) | Update fields. |

File format: see DESIGN.md §3.4. Comment header
`^## (c\d+) · (\S+) · (\S+Z)( \[(event|run): [\w-]+\])*$`. Headers are
recognized outside code fences before the first comment (the display
block); after the first comment every matching line is a header, and a
line starting `## c<digit>` that is not a valid header makes the file
broken (written bodies are always escaped).

## vr/__main__.py

`python3 -m vr` calls `vr.cli.main()` and exits with its return value (exit 2 if `vr/cli.py` is missing).

## vr/cli.py and bin/vr

`bin/vr` (sh) resolves its own path through symlinks and runs
`python3 -m vr "$@"` with `PYTHONPATH=<plugin root>`. `cli.main(argv=None) -> int`.

Global options, accepted before or after the verb: `--json` (machine output;
errors print `{"error": msg}` on stdout plus `vr: msg` on stderr, exit 1),
`--wt PATH` (default: the git worktree containing cwd, else `~/zen`),
`--as user|claude` (default `claude` when `$CLAUDECODE=1`, else `user`).
Writes by `claude` pass `$CLAUDE_CODE_SESSION_ID` as `claude_session` (set
only if empty). Thread ids accept `T-003`, `T-3` or `3`. `--body TEXT` or
`--body -` (stdin). Env: `VR_PORT` (default 4800), `VR_STATE_DIR` (default
`~/.local/state/vr`: `serve.pid` JSON `{pid, port, host, started}`, `serve.log`;
a relative value is resolved against the cwd, and `open` passes `VR_STATE_DIR`,
`VR_ARCHIVE_DIR` and `VR_REPO` to the daemon, which runs from `~`, as absolute paths, plus
`VR_HOME`, the worktree it opens, which the page shows when its URL names none),
`VERSE_HOSTNAME` (URL host, default `localhost`).

| Verb | Behaviour (`--json` output) |
|---|---|
| `open [WT] [--port N] [--host H]` | Start `nohup python3 -m vr serve` in the background unless a live server is recorded; wait until the port accepts (exit 1 with the log tail if the child dies). Prints `http://$VERSE_HOSTNAME:<port>/?wt=<toplevel>` (`{url, pid, port, started, wt, log, baseFound}`); when the base is not found it warns on stderr that the diff starts at the root commit. A running server's port wins over `--port`. |
| `serve [--port N] [--host 0.0.0.0]` | Foreground: lazily imports `vr.server`, writes the pidfile with its own pid, calls `server.serve(host=, port=)`, removes the pidfile on exit (SIGTERM -> SystemExit). Refuses if another live server is recorded. |
| `status` | Exit 0 and `{running: true, pid, port, host, started, url, log}`, or exit 1 `{running: false}`. |
| `stop` | SIGTERM (SIGKILL after 5 s), remove the pidfile (`{stopped, pid}`). |
| `list [--open] [--sent] [--mine] [--all-worktrees]` | `{wt, key, threads: [thread]}`; `--mine` = `waitingOn == --as`. Broken rows kept (and kept by `--open`). `--all-worktrees` adds `worktrees: [{wt, key, threads}]`, every worktree of the repo with matching threads (used by /v:review to find the worktree the UI sent threads from). |
| `show T [--now]` | Text: the thread file verbatim (a NUL becomes U+FFFD), then with `--now` a `## now (worktree\|merge-base) · anchor: <state>` block: `pin: <state> (<why>)`, path:range (`was a-b` if moved), suggested resolving commit when open and not current, and the resolved range +-10 lines numbered, range lines marked `>`. When the range is gone it says which: "file deleted", or "the commented lines are no longer in this file (the file still exists)" followed by the current code +-10 around the old range, unmarked. A binary file: "binary file, no code excerpt". JSON: thread dict plus `now: {state, path, side, lines, was, target, target_sha, binary, file_exists, code: {start, end, lines} \| null, suggested_commit, pin, pin_why}`. New side resolves against `snapshot()`, old side against the merge-base. |
| `comment --path P --lines N[-M] [--side new\|old] --body` | `anchor.capture` then `create`. P is repo-relative, absolute, or relative to cwd. Returns the thread. |
| `reply T --body` | `comment` op. |
| `resolve T [--kind manual\|code-change\|answered\|wontfix] [--commit SHA\|worktree] [--body]` | `resolve` op (kind default manual). |
| `reopen T [--body]` | `reopen` op. |
| `repin T [--lines N[-M]] [--path P] [--body]` | `pin.repin`; without `--lines`, where the code is now. |
| `discard T [--body]` | `resolve` with kind `discarded`; like `resolve --kind discarded`, refused (exit 1) on a pinned thread (`pin.why_not_discard`, checked under the store lock). |
| `ask T [--mode answer\|fix\|verify\|triage] [--force] [--port N]` | POST (an explicit `--port` wins over the pidfile) `http://127.0.0.1:<port>/api/threads/T/ask` with `X-VR: 1`, body `{wt, mode, force?}`; prints the server's job JSON (`queued <mode> job for T (<id>)`). Exit 1 with "not running ... vr open" when the server is down, or the server's error on 4xx/5xx. |
| `check` | `store.check()`; exit 1 when there are problems (`{wt, key, problems}`). |
| `restore KEY [--overwrite]` | `Store(wt, KEY).restore()` (`{wt, key, restored}`); exit 1 if there is no archive. |

Internals tests patch: `cli._serve_argv(host, port) -> argv`, `cli.running()`,
`cli.stop_server()`, `cli.start_background(host, port, repo=None, home=None)` (home: the worktree `vr open` starts it for, passed as `$VR_HOME`), `cli.now_view(wt, thread, live=None)`.

## vr/server.py

`ThreadingHTTPServer`, stdlib only. No auth (D2). Every non-GET `/api`
request must carry `X-VR: 1`, else **403** (OPTIONS included); no CORS
header is ever sent. A response sent without reading the request body
(any error before parsing, or a route that takes none) carries
`Connection: close` and closes the connection, so leftover body bytes can't
be parsed as a smuggled second request; `Transfer-Encoding` is rejected (400).
`serve()` calls `runner.shutdown()` on exit. Errors are JSON `{error}` with 400 (bad input,
StoreError, ValueError), 404, 405, 409 (a refusal, `store.StateError`, body `{error, ...data}`), 410 (deleted worktree), 413 (a body over
`MAX_BODY`, 1 MiB: "request too large (limit 1 MB)" with `limit`), 501 or 500 (GitError).

| Function / class | Description |
|---|---|
| `serve(host="0.0.0.0", port=None, *, repo=None, ui_dir=None, poll=2.0)` | Serve forever. `port` defaults to `$VR_PORT` or 4800. |
| `make_server(host, port, *, repo=None, ui_dir=None, poll=2.0, hub=None, home=None) -> Server` | Bound server, not yet serving (port 0 = ephemeral). `srv.app.hub` is the JobHub; `srv.app.repo`, `srv.app.ui_dir`, `srv.app.home` (`home` or `$VR_HOME`, realpath; `app.home_wt(wts)` is it when listed and on disk). |
| `JobHub()` | Event fan-out + job/since state, shared with `vr.runner`. |
| `JobHub.publish(ev: dict)` | Send to SSE streams. With `wt`, only that worktree's streams get it; without, all. If `ev["job"]` is a dict with `id`, it becomes the hub's latest view of that job. |
| `JobHub.subscribe() -> queue.Queue` / `unsubscribe(q)` | Raw subscription (each SSE stream uses one). |
| `JobHub.set_since(wt, tree)` / `get_since(wt)` | "since Claude" pre-Fix snapshot tree per worktree (in memory; keyed by realpath). `set_since` publishes `{type:"since", wt, tree}`. |
| `JobHub.jobs() -> [job]` | Latest published job dicts, oldest first (last 50). |
| `why_not(wt, th, action, runner, held=None, p=None) -> str`, `ACTIONS` | The one permission rule per thread action (below); `runner` is the `vr.runner` module or None; `held` (`pin.why_held`) and `p` (pin state) are computed when needed and not given. |
| `build_diff(wt, base, target, path=None)`, `diff_range(app, wt, mode, frm, to, mb)`, `commit_range(wt, frm, to, mb)`, `threads_payload(wt, target, base, runner)`, `thread_view(...)`, `capture_for(wt, path, lines, side, rev, base)` | Route internals, importable for the CLI. |

Repo: `repo` arg, else `$VR_REPO`, else `~/zen`. `wt` (query param, or
`wt` in a POST body) must be one of `git -C <repo> worktree list` paths
(realpath compare), else 400; omitted = home (`app.home_wt`), else the first (main) worktree. A listed
worktree whose directory is gone (prunable) is **410** "This worktree no
longer exists: <path>" on every route that takes `wt`; the UI then reloads
`/api/worktrees` (which reports it `exists: false`) and offers another.
Threads dir is never in a diff only because zen ignores `/project`.

Runner hook: `POST .../ask` imports `vr.runner` lazily and calls
`runner.enqueue(hub, wt, thread_id, mode, force=False) -> job dict` (as
queued: the snapshot is taken before the worker can pick the job up)
(its refusals are `store.StateError` -> 409 with the message; a job
already on the thread adds `job`; `runner.DirtyGuard`, the dirty guard,
adds `force: true`, the one refusal `force` overrides);
`POST /api/jobs/<id>/stop` calls `runner.stop(job_id)` (return False ->
404; a dict is returned as is). `GET /api/jobs` uses `runner.list_jobs()`
or `runner.jobs()` if callable, else `hub.jobs()`. The runner publishes
its job events through `hub.publish({type: "job"…, wt, job: {id, …}})`
and records the pre-Fix tree with `hub.set_since(wt, tree)`. Without
`vr/runner.py` these routes return 501.

### Routes

| Route | Payload / response |
|---|---|
| `GET /api/worktrees` | `{repo, home, baseRef, worktrees: [{path, name, branch, head, detached, key, exists}]}`; `home` is the worktree `vr open` started the server for, or null (unset, gone) |
| `GET /api/log?wt=` | `{wt, baseRef, baseFound, base (merge-base sha), head, commits: [{sha, short, subject, author, date}]}` newest first; `baseFound` false when the merge-base fell back to the root commit |
| `GET /api/diff?wt=&mode=&from=&to=&path=` | `{wt, mode, baseRef, baseFound, since, repoState, base, target, patch, files: [{path, oldPath, status, additions, deletions, binary, large, hash}]}` (`repoState` = `gitx.repo_state`; in the worktree and since views a path in its `unmerged` gets status `unmerged`, `_mark_unmerged`), plus `from`, `to` (the selection as full shas, oldest first) in commits mode (see below) |
| `GET /api/file?wt=&rev=&path=` | `{wt, rev (resolved sha), path, text}`; `rev` = commit/tree sha or `worktree` (default); 404 if absent |
| `GET /api/threads?wt=&target=&base=` | `{wt, key, target, base, threads: [thread + anchor + pin + can], others}` (see below; `others` = `Store.other_reviews()`, the branch's empty list names where the threads went); `pin` = `pin.info` against the live code: `{pin: pinned\|outdated\|orphan\|lost, path, lines, anchorState, repinTo, why, fileExists}`; `can` (below) |
| `POST /api/threads` | body `{path, lines: [s, e] \| n, side?: new\|old, body, rev?, base?}` -> 201 thread + anchor. Written as `user`. |
| `POST /api/threads/<T-NNN>/reply` | `{body}` -> thread (op comment); refused (`can.reply`) while a run is on it |
| `POST /api/threads/<T-NNN>/resolve` | `{kind?: manual\|code-change\|answered\|wontfix\|discarded, commit?: sha\|"worktree", body?}` -> thread; refused (`can.resolve`) when already resolved or while a job is queued or running on it; kind `discarded` is the discard action (`can.discard`) |
| `POST /api/threads/<T-NNN>/reopen` | `{body?}` -> thread; 409 "T-NNN is already open" |
| `POST /api/threads/<T-NNN>/sent` | `{body?}` -> thread (event `sent`); refused per `can.send` |
| `POST /api/threads/send-open` | `{}` -> `{sent: [ids]}`: `sent` event on every thread `can.send` allows, checked and written under one lock (a repeated request sends nothing twice) |
| `POST /api/threads/clear-lost` | `{body?}` -> `{cleared: [ids]}`: resolves as `discarded` every open thread whose pin is `lost` and that `can.discard` allows (so not one with a job queued or running), checked and written under one lock with one live snapshot (a repeated request clears nothing twice); 409 "Nothing cleared: " + `pin.why_held` mid-rebase or mid-merge. `body` goes on each resolve comment. |
| `POST /api/threads/<T-NNN>/ask` | `{mode: answer\|fix\|verify\|triage, force?}` -> 202 job dict from `runner.enqueue`; 409 with `runner.why_not_ask`'s reason, "a job for T is already queued/running (id)" (with `job`), or the dirty guard (with `force: true`) |
| `POST /api/threads/<T-NNN>/repin` | `{lines?: [s, e], path?, body?}` -> thread (op repin, as `user`). Without lines: where its code is now. Refused per `can.repin` (pins held), and 409 when there is nowhere to put it (code not found without lines, a range past the end) |
| `POST /api/threads/<T-NNN>/discard` | `{body?}` -> thread (resolve, kind `discarded`); refused per `can.discard` |
| `POST /api/threads/repin-auto` | `{}` -> `{repinned: [ids]}`: every open orphan with `repinTo`; 409 with `pin.why_held` mid-rebase or mid-merge |
| `POST /api/jobs/<id>/stop` | `{}` -> `runner.stop` result or `{id, stopping: true}` |
| `GET /api/jobs` | `{jobs: [job]}` |
| `GET /api/events?wt=` | SSE (below) |
| `GET /`, `/<file>` | Static files from `vr-ui/` (next to the package; `ui_dir` overrides). `/` -> `index.html`. Traversal outside the dir -> 404. `.js` is `text/javascript`. Non-GET -> 405. |

Error bodies are `{error}` plus `ApiError.data` / `StateError.data`: `job`
(the job id) on a refusal that holds only while that run is on, `force:
true` on the dirty guard.

**Thread actions** (`can`, `why_not`). Every non-broken thread in
`/api/threads` and in a write route's reply carries `can: {reply, resolve,
discard, send, repin, answer, fix, verify, triage}`, each `null` when the
action applies now or a sentence saying why not (ready for a tooltip or
toast). The route for each action refuses exactly when its key is non-null,
with that sentence as a 409 `error` (and `job` when a run is the reason);
the check and the write happen under one store lock. A broken row has every
key set to "T-NNN is broken" (its routes answer 400, as `store.apply` says,
except `sent` and `ask`: 409). The rules, first match wins:
- A run on the thread (`runner.running_job`): `reply` waits for a running
  one only (a queued run reads the reply when it starts); `resolve`,
  `discard`, `send` wait for a queued or running one ("Claude is fixing
  T-NNN; resolve it when the run ends", the verb from the job's `doing`).
  Ask modes: "a job for T-NNN is already queued (id)".
- `send`: `store.why_not_send` (broken, resolved, already sent, your turn).
- `resolve`, `discard`: "T-NNN is already resolved" on a resolved thread.
- `discard`: `pin.why_not_discard` (pins held, or the thread still pinned).
- `repin`: "T-NNN not repinned: " + `pin.why_held`; a resolved thread may be
  repinned. Whether there is code to pin to without picked lines is not in
  `can` (the route answers 409 then; `pin.repinTo`/`pin.lines` tell).
- `answer`, `fix`, `verify`, `triage`: the runner is installed, then
  `runner.why_not_ask` (open; Fix not on a question, the old side or a gone
  file; verify/triage by pin state, not while pins are held). The UI-only
  rule that Answer waits on the user's turn is not in `can`.
- `reply` on a resolved thread applies (a comment reopens nothing).
`reopen` is not in `can`: it applies exactly when `status` is `resolved`.

All write routes also accept `wt` in the body, `?target=` to choose the
tree the returned thread's `anchor` is resolved against (default
`worktree`), and publish `{type:"changed", what:"threads", wt}`
immediately (the stat watch will also report it).

**Diff modes** (`base`..`target`, both full shas):
- `worktree` (default): merge-base .. `snapshot()` tree (untracked included).
- `head`: merge-base .. HEAD commit.
- `commits`: `from` and `to` are the oldest and newest selected commits,
  both inclusive; base = `from`'s first parent (empty tree for a root
  commit). `to` defaults to `from` (or HEAD); `from` defaults to `to`, so
  `to=<sha>` alone is one commit. Given newest first (`to` an ancestor of
  `from`), the two are swapped. Both must be commits of the branch,
  merge-base..HEAD (`gitx.on_branch`), else 400: an unknown rev names its
  parameter (`unknown commit 'deadbeef' (to)`), a known one off the
  branch (main, the merge-base, an amended-away commit, a tree) reads
  `commit 80271eb (main) is not on feature/rate-limits` (the rev in
  brackets when it was not a sha); a bare `mode=commits` on a branch with
  no commits of its own is `no commits on <branch> since <base>`.
  `commit_range(wt, frm, to) -> (from, to)` holds these rules; `/api/diff` returns its result as
  `from`/`to`, so a short sha or a bare `mode=commits` comes back resolved.
- `since`: `hub.get_since(wt)` .. `snapshot()`; 404 "no Claude fix has
  run in this worktree since the vr server started" (the snapshot is in
  memory only).

`patch` is `git diff -M -U3 base target` (a/ b/ prefixes) concatenated
per file, ready for `parsePatchFiles`. Chunks pair with `files` in order;
a type change is two `diff --git` sections with the same header line and
stays one chunk (the UI joins the halves into one file diff). Each file
has `newLines`: the new side's line count (`gitx.line_counts` at the
target) for modified and renamed text files, else null; the UI uses it to
drop the trailing "more context" row when the last hunk reaches the end.
A file is `large` when it is a
lockfile (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `go.sum`,
`Cargo.lock`, `uv.lock`, ...) or its patch exceeds 400 KB; large files are
listed in `files` with their counts but their hunks are left out of
`patch`. `?path=<p>` (new or old path) returns just that file, never
flagged large. `status` is `added|modified|deleted|renamed|type-changed`, or `unmerged` (above). Copies are not detected (`-M` only): a copy is `added`.
`hash` is the sha1 of the file's patch chunk (key for "viewed"), taken
before the size check so a patch over 400 KB has one too; a lockfile left
out of the patch gets the sha1 of its `git diff --raw` line (both blob
shas). It is null only if git gives neither. `since` is the stored since-Claude tree or null.

**Thread + anchor** (`/api/threads`, write routes): the store thread dict
plus `anchor: {state: current|moved|changed|outdated|uncommitted, path,
side, lines, target, error?}`, from `anchor.resolve` against `target` (new
side) or `base` (old side); `uncommitted` (lines null) replaces
`outdated` for a dirty new-side thread when `target` is a commit (HEAD or
commits mode): its lines were never in that view, so it has not changed; `changedSinceComment` (open and state is `changed` or
`outdated`; a `moved` anchor is the same text on shifted lines and gets no
badge; an approximation of "code changed after the last comment");
`suggestCommit` (short sha, `"worktree"` or null; computed only when
`changedSinceComment` on a new-side anchor). Pass the diff's `target`
and `base` so threads resolve against the exact tree the diff showed.
`target` defaults to a fresh `worktree` snapshot, `base` to the
merge-base. Broken files come through as broken rows, no `anchor`.

**Creating** (`POST /api/threads`): `lines` are numbers on the side shown.
New side: when `rev` is a commit that is not the current file content
(commits/head mode on a dirty file), the snippet is read from that
commit (`src` = `commit` = rev); otherwise from the working tree via
`anchor.capture`. Old side: read from `base` (the diff's base; default
the merge-base). A commit `rev` other than HEAD must be on the branch
(merge-base..HEAD), and a commit `base` must be the merge-base or on the
branch, else 400 (`commit <sha7> is not on <branch>`): threads are made
on the PR's code only. Tree revs (worktree and since snapshots) pass.

**SSE** `GET /api/events?wt=`: `text/event-stream`, one JSON object per
`data:` line. First `{type:"hello", wt, since}` (`since`: the stored
since-Claude tree or null, so a page learns of a restart that lost it). Every `poll` seconds (2 s)
stat() of `<gitdir>/HEAD`, `<gitdir>/index`, `<common>/packed-refs`, the
branch ref, and the threads dir plus each thread file (no git status):
`{type:"changed", what:"git", wt}` / `{type:"changed", what:"threads", wt}`.
Plus every hub event for this worktree (or without `wt`), `{type:"since",
wt, tree}`, and every job state change (a job event carrying `job`) from the
runner whatever its `wt` (one queue serves all worktrees, so a page can show
what holds its job up); another worktree's `text_delta` and `tool` events
are not forwarded. `{type:"ping"}` after `HEARTBEAT` (15 s) idle: an event, not an SSE comment, so the page's watchdog (`live.js`) hears a quiet server.

## vr/runner.py

Headless `claude -p` jobs for Ask Claude. One daemon worker thread runs one
job at a time; the rest wait FIFO. State is in memory (module globals).

| Function | Description |
|---|---|
| `enqueue(hub, wt, thread_id, mode, force=False) -> job` | Queue an `answer`/`fix`/`verify`/`triage` job (verify: read-only, asks whether the changed code addresses the first comment). `hub` may be None. ValueError: bad mode, unknown thread. `store.StateError` (409 at the server): `why_not_ask`'s reason, a job for that thread already queued/running (data `job`), or (`DirtyGuard`, a StateError with data `force: true`) the dirty guard refused Fix. |
| `why_not_ask(wt, th, mode, held=None, p=None, live=None) -> str` | '' when mode applies: not broken, open ("T is resolved; reopen it first"); Fix not on a question, not on the old side, not when the file is gone (facts only, no advice: whether Answer applies is the page's to say); verify/triage by `pin.why_not`. `held`, `p` (pin state) and `live` (`pin.live_targets`) are computed when not given. `server.why_not` reports it in `can`. Checked at `enqueue` and again when the job starts (a failed job "Not run: …"), where one `live` snapshot serves the check, the prompt and a Fix's since tree. |
| `doing(job) -> str \| None`, `DOING` | A run's verb by mode for refusals: "fixing", or "about to fix" while queued; None once ended. Every public job dict carries it as `doing`. |
| `claude_bin()`, `NOT_STARTED` | `$VR_CLAUDE` or `claude`; the sentence for `nice`'s 127/126 (claude not found / not executable). |
| `running_job(wt, thread_id, queued=False) -> job \| None` | The running job on that thread (a queued one hasn't read the thread yet, so it counts only with `queued=True`: for resolve, discard and send). |
| `READ_CMDS`, `TOOLS`, `FAIL_TEXT` | The read-only Bash rules every mode allows (git diff/log/show/status/ls-files/ls-tree/grep/blame, ls, file, head, wc); the allowlist per mode; the sentence a failed run's `error` leads with, by result subtype. |
| `stop(job_id) -> job \| False` | Queued: dropped, state `stopped`. Running: sets `stopping: true` on the job and publishes it, SIGINT to the process group, SIGKILL after `STOP_GRACE` (5 s); returns the job plus `stopping: true`. The stopped job's `error` is only the runner's reason (timeout, shutdown; plus Claude's partial edits), never the child's stderr: a user's stop has none. False if not queued/running. |
| `shutdown(grace=STOP_GRACE) -> int` | Stop every queued/running job (SIGINT the process groups, SIGKILL after `grace`), error "stopped: vr server shut down". Called from `server.serve()`'s finally and `atexit`. Returns how many jobs it stopped. |
| `list_jobs()` / `jobs() -> [job]` | Last 50 jobs, oldest first. |
| `get_job(id) -> job \| None`, `wait(id, timeout=None) -> job \| None` | Lookup; block until the job leaves queued/running. |
| `dirty_reason(wt, thread) -> str \| None` | Dirty guard: the anchored file differs from HEAD (worktree or index), unless its blob id is exactly what an earlier Fix job in this process left. A Fix marks a changed path only when it was clean (HEAD's blob) or Claude's before the run; a forced Fix over the user's edits removes the mark. |
| `build_prompt(wt, thread, mode, live=None) -> str` | `Review thread T from vr …:` + the `vr show T --now` text (`cli.thread_text`, `cli.now_view`/`format_now`; never a NUL, which argv cannot carry) + mode instructions. The leading line keeps the argv value from starting with `-`. |
| `build_command(wt, prompt, mode, session=None) -> argv` | `nice -n 10 claude -p PROMPT --output-format stream-json --verbose --include-partial-messages --append-system-prompt-file vr/claude-rules.md --json-schema SCHEMA --max-turns 15 --permission-mode dontAsk --allowedTools …` (+ always `--disallowedTools Bash(git diff *--output*),Bash(git log *--output*),Bash(git show *--output*)`, Fix adds `Edit(//<wt>/project/reviews/**),Write(…)`; + `--resume <claude_job_session>`). `$VR_CLAUDE` overrides the binary name. |

Job dict: `{id, wt, thread_id, mode, force, state: queued|running|done|failed|stopped,
created, started, ended, run: "R-NNNN"|null, cost, turns, denials: ["Tool: summary"],
tools: [{name, summary, id, denied}] (last 30; `denied`: the permission rules refused the call),
text (streamed text: plain text deltas, then the StructuredOutput `reply` as it streams; last 20k chars), error,
comment: "cN"|null, resolved: bool, action, session_id, edited: [path] (files the Fix changed, done or not),
since: tree|absent (a Fix's pre-run snapshot; the page offers Show since Claude only when it equals the hub's current one), late: bool (the reply was written before a newer user comment), stopping: bool (a stop was asked and the
process has not exited yet; false in every state but running), doing: "fixing" | "about to fix" | … | null
(`doing(job)`: the verb while queued or running, null once ended)}`. Claude's resolve at
write-back is skipped when the thread was resolved meanwhile (StateError).

Process: cwd = worktree top level, stdin /dev/null, environment inherited plus
`VR_JOB=1`, own process group. Fix takes `gitx.snapshot()` first and calls
`hub.set_since(wt, tree)`. Raw stdout goes to `<review>/runs/R-NNNN.jsonl`
(numbered max+1, last 20 kept). Wall-clock cap 20 min (then stopped).

Hub events (`hub.publish`): `{type:"job", wt, job_id, thread_id, state, job}` on every
state change, and again (still running) when a tool chip turns denied; `{…, text_delta}` (coalesced ~150 ms, never empty;
`ReplyScanner` decodes the reply out of StructuredOutput's `input_json_delta`) and
`{…, tool: {name, summary, id, denied}}` while running, without `job` (so the hub's job view isn't overwritten). After a
successful write-back also `{type:"changed", what:"threads", wt}`.

Write-back (author `claude`): success = exit 0, a `result` event, not `is_error`,
`subtype == "success"`. Then a `comment` op with `structured_output.reply`,
events `[ask-answer|ask-fix]` (verify uses ask-answer), `run`. Late: when the user
commented (not bookkeeping) after the comments the run read, the reply also gets event `late` and a line
naming those comments, and nothing else happens (no resolve, repin or discard). The same holds when the thread is no longer open at write-back (resolved from the CLI during the run): the reply posts with a line saying so, without `late`. `claude_job_session`
set to the result's `session_id` (`set` op, overwrites). Only that field is
ever resumed; a failure saying "no conversation found" clears it. Fix + action `edit`: the reply gets an
"Unverified: …" line unless it already says unverified. `resolve: true` (and
action != need-input) adds a `resolve` op (separate empty comment, same `run`):
kind `code-change` (edit, commit `worktree`), `answered` (commit null) or
`wontfix` (commit null); verify + action `answer` resolves as `code-change` with
commit = `anchor.suggest_resolving_commit` or `worktree`. Triage (its own schema:
`reply`, `action: repin|discard|keep`, `path?`, `lines?`) never resolves: `repin` calls
`pin.repin` (author claude; a bad range posts "Could not repin: …" and counts as keep),
`discard` resolves as `discarded`, `keep` changes nothing. Missing `structured_output`: the raw `result` text is
posted ("No structured reply; raw output: …"), action `need-input`, no resolve; a structured reply with empty text posts "(Claude returned an empty reply.)", and nothing at all "(Claude returned no reply.)".
Failure (nonzero exit, `is_error`, non-success subtype such as
`error_max_budget_usd`/`error_max_turns`, no result): state `failed`, `error` =
a sentence (`FAIL_TEXT[subtype]`, else "Claude Code ended the run with
'<subtype>'…"; "The claude process exited with status N." when there is no
subtype; "Claude Code could not be started: <bin> was not found…" for exit 127 with no result (`NOT_STARTED`, 126: not executable), else "The run ended without a result…") + Claude's error text + stderr tail, no comment. Stopped: no comment. Every Fix (done,
failed or stopped) records the paths it changed since its snapshot as
Claude's edits (dirty guard) and lists them in `edited`; a failed or
stopped one also names them in `error`.

`vr/claude-rules.md` is passed with `--append-system-prompt-file`.

## vr-ui/ (browser UI)

Vanilla ES modules, no build. `index.html` loads `app.js` as a module at the
end of `<body>`; no module touches the DOM at import time. Leaf helpers
(`dom.js`, `fmt.js`, `md.js`, `model.js`, `api.js`, `toast.js`, `menu.js`,
`chips.js`) and `state.js` never import feature modules. Feature modules may
import each other (the cycles are safe: no import is used at top level).
`keys/` imports the features; nothing but `app.js` imports `keys/`, and
nothing imports `app.js`. Cross-module refreshes go through the `state.js`
bus (`on`/`emit`).

- `app.js`: entry point. `wire()` (DOM listeners), `main()`, `window.vr`.
- `dom.js`: `$`, `h`, `put`, `plural`, `editable` (text boxes only: no
  checkbox, button or select), `isToggle` (checkbox / radio: Space toggles it natively, Enter
  through the key layer), `keepFocus(fn)` (focus that fell to the page
  during fn goes back, with a text box's selection: to the same element,
  or to its rebuilt twin by `data-sha` / `data-tid` / `data-k` /
  `data-focus-key`), `retryBtn(fn)`, `copyText`,
  `scrollIntoPaneY`, `paneView(pane)` (what scrolls a pane and the box it
  is seen through: the pane, or the page between the sticky header and
  the status line when the pane doesn't scroll, as in the stacked layout; every pane scroll and
  on-screen test measures through it), `bindTextarea`, `LINE_H` (=
  `--diffs-line-height`).
- `fmt.js`: formatting (paths, `relDir`/`dirLabel`/`dirText` (the root
  folder is '/' everywhere), `rangeText`, `shortSha` (7 characters, every
  sha label), `locText` (`old` appends ' (old)'; `ascii` joins a range
  with '-' instead of the shown en dash, for yanked text), `lineKey`, times,
  `plainText` (built on `md.js`, so row titles read like the card),
  `idList(ids, max=4)` ('T-001, T-002, T-003 and 15 more'),
  `fmtTime` (numeric hours: '7:03 AM'),
  `normPath` (an absolute path's plain form: no trailing slash, './',
  '..' or doubled slashes), `COMPOSE_HINT`, `renamedFrom(meta)` (a rename's
  old path, else null), `STATUS_LETTER` (A M D R T, U for `unmerged`),
  `statusText(meta, fd)` (the status in words for the status letter's
  tooltip; modes from the parsed patch: an added or deleted symlink reads
  'Added (symlink → <target>)', another non-plain mode 'Added (mode
  100755)'), `LINK` / `PLAIN` (the symlink and plain file modes)).
- `model.js`: domain rules, no DOM (`FILTERS`, `visibleThreads` (filter plus
  `S.stickyThread`), `inFilter`, `KIND_LABEL`, pins, job state (`state`
  is queued, running, done, failed or stopped: `jobRank` 0 / 1 / 2,
  `jobDone`, `jobActive`, `jobRunning`), `activeJob(S, tid)`,
  `whyNot(t, action)` (the one rule for a thread action: the server's
  sentence in `t.can`, '' when it applies, ending in a full stop; the
  page's own two rules on top: Answer waits on the user's turn, and a
  refused Fix / triage adds 'aa asks for an answer' / 'av asks Claude to
  verify it' when that ask applies), `whyPinsHeld(S)` (from
  `S.diff.repoState`: 'Rebase of feature/x in progress · router.go
  unmerged: pin states are provisional until …', why Update, Clear and
  Verify wait, as `pin.why_held`), `repinLines` (where p repins), `repinPick(S, t, sel)` /
  `whyNotPick` (lines picked in the diff: the draft's range or a visual
  selection, on t's side, in the Worktree view), `whyNoRepin` (p's toast,
  by pin state), `saidComments` (bodies that aren't repin notes: the
  count and the row's last line, late replies included), `toolChip` (`{label, denied}`),
  `toTriage` (orphan/lost only), `changedToVerify`, `toClear` (the
  bulk actions' lists and counts: Claude not the last author (the
  server's `lastAuthor`), no run on the thread), `fileOfThread` (null for
  a broken thread, a file not in the diff, or an `uncommitted` anchor:
  the view doesn't show those lines, so the thread is 'panel'),
  `threadCounts`).
- `chips.js`: `statusLetterEl(meta, fd)` (the A/M/D/R/T letter, tooltip
  `fmt.statusText`), `badge(text, tone, {outline, count, mono, cut, title})` (the one
  status primitive: `.badge.tone-*`; `cut`: free text such as a tool call,
  one line with an ellipsis), `stateBadge` / `turnText` (turn or
  resolution; the status line uses the same text), `pinBadge`, `anchorBadge`
  (moved / changed / outdated / uncommitted), `elsewhereBadge(th)` ('not in
  this diff', the row's and the card's, its tooltip saying why),
  `authorLabel` (a coloured name, not a badge), `threadBadge(counts)` (the
  only thread-count UI: tree files and folders, diff folder and file
  headers), diff stats, `fileStat(meta, cls)` (a file's '+a −d', a
  'bin' chip for a binary file, null for a change with no lines; tree and
  file header), status letters.
- `menu.js`: `<details>` dropdowns, built once and updated in place
  (`setMenuDisabled(d, on)`: any `details.menu`, index.html's commit
  picker too; sets `aria-disabled` on its summary, and `initMenus` stops a
  disabled summary's click, which Enter and Space also send); `initMenus()` closes them on outside click and on
  Esc (caught in the capture phase, so the key layer doesn't also act on it);
  an opening menu that would run past the viewport's right edge moves left,
  and one that would run under the bottom bars (status line, threads
  footer) opens upward (`.up`) when it fits (`fitMenu`). A menu opened from the keyboard (its summary focused)
  moves focus to its `.on` or first item (`focusItem`, also used by
  `controls.openCommitPicker`); a closing menu blurs focus left inside
  its list. `menuItems(list)`: the items keys reach (not disabled or
  hidden), walked by `keys/dispatch` `menuKeys` (j/k, arrows, Home/End;
  Shift-Enter is a shift-click).
- `toast.js`: transient messages (bottom centre, in a `role=status`
  polite live region; errors are `role=alert`), with an optional inline
  action button; a `key` (a thread id, 'filter'; default the kind and
  message) names what a toast is about, and a new toast with the key of
  one on screen updates that one in place with a fresh timer, so repeats
  never stack; the timer pauses while the pointer or focus is on it
  (restarting in full); at most three show: past that the oldest plain
  (ok / info) toast goes first, the new one included, then the oldest
  error, an action (undo) toast last. `toastError(what, e)` is the one wording for a failed
  action: `'<what>: <reason>'` ("Could not send to Claude: ...").
- `state.js`: `S` (the full state shape), `store` (localStorage;
  `viewedKey(f)` is per path and patch hash, `viewedAtKey(f)` holds the
  hash a path was last marked viewed at, per compare view (the mode; in
  commits mode the range), since each view has its own patch of a file),
  `readUrl()` (validates the mode against `MODES`; returns a note when it
  dropped one), `readPrefs()` (diff style and sort; the thread filter is
  per worktree under `filterKey(wt)`, read back by `data.fetchThreads`
  with a worktree's first list), `writeUrl({push})` (push: a picked view gets
  a history entry; else the entry is replaced; one commit is `to=` alone),
  the bus, `effectiveStyle()` (unified at phone width or when
  the diff pane is under `SPLIT_MIN`, `S.centerNarrow`; else `S.diffStyle`;
  `isNarrow`, `NARROW`).
- `api.js`: fetch; every non-GET sends `X-VR: 1`. Failures are
  `ApiError(status, message, data)`: status 0 and "the vr server is not
  reachable" when no response came, or "the vr server is not answering (no
  reply in 20 s)" when none was complete within 20 s (the request is
  aborted); `data` is the error body's other
  fields (`job`, `force`); a non-JSON error body becomes its text
  when short and plain, else `HTTP <status> <text>`. `post` refuses a
  body over 1 MiB (= server.MAX_BODY) before sending, as the
  server would: `ApiError(413)` 'request too large (limit 1 MB)', the
  wording every caller shows. `setOnGone(fn)`: a 410 from any request
  calls fn(message) (data.js: `worktreeGone`). `get(path, params,
  {latest: key})` answers only while it is the newest request of that
  key and no `resetEpoch()` came since. A stale answer, and a 410 handed
  to onGone, reject with an ApiError marked `quiet`, which the loaders
  drop.
- `data.js`: `start()` (worktrees, then events, jobs, log, diff; a failed
  worktree list shows a Retry), `refresh()` (re-runs `start` when that never
  got through; restarts a dead event stream; shows the loading note at
  once; lists worktrees before the log and diff, and a failed list ends it
  with 'Could not refresh: …' (a toast over a diff, else the pane with a
  Retry); while `S.gone` only re-checks), loads worktrees (a `?wt=`
  written another way (`fmt.normPath`) or naming a directory inside a
  worktree opens that worktree and the URL is corrected silently; an
  unknown or deleted one falls back, in worktree mode, with a toast; no
  `?wt=` opens the fallback silently. `fallbackWt()`: `S.home` (the
  worktree `vr open` started the server for), else the main checkout
  (`S.repo`) on a branch other than the base, else a worktree on such a
  branch, else the first; the gone notice's Open offers the same;
  `refreshWorktrees()` updates names and checks `S.wt`: listed but not on
  disk, or no longer listed while the server's repo is still `S.repo`
  (`git worktree remove`), is `worktreeGone`; not listed because the
  server now serves another repo falls back with a toast via
  `switchWorktree`; it returns false when `S.wt` was not good, true
  otherwise, also when the list failed, unless `{report: true}` (Refresh):
  then the failure is thrown; `settleWorktree(all, repo)`: ok, gone,
  removed or other, also for `recheckGone`), log (latest only; a failure shows in the picker
  with a Retry; in commits mode a picked sha that left the log is toasted),
  diff (`diffQuery`; `loadDiff({keepScroll, push})`: latest only, adopts the
  server's full `from`/`to`, pushes history only once loaded; on a 4xx for
  a non-worktree view falls back to worktree with one toast, on a 4xx for
  the worktree view lets `refreshWorktrees` check the worktree, on other
  failures restores the view on screen and toasts, or with no diff shows
  the error with a Retry, sets `S.diffError` (the panel note; the tree
  renders nothing without `S.diff`) and still loads threads; a loaded
  diff sets `S.since` from the payload, null included), threads (`loadThreads`
  is coalesced: awaiting it means `S.threads` reflects a fetch started
  after the call; it reads against the worktree when there is no diff; a
  fetch whose `S.diff` was replaced meanwhile is dropped, its error too;
  a fetch sets `S.otherReviews` from the payload's `others`;
  `S.threadsLoaded`/`S.threadsError` drive the panel's loading and error
  text), `applyUrl()` (popstate), `resetView(why)` (first shelves unsent
  text with `why`, `unsent.js`) and `switchWorktree(wt, {push, mode,
  from, to, why})`; `resetView` bumps the api epoch, so every load for the
  old view is dropped. A 410 from any request is `worktreeGone(msg, {removed})`
  (api.js onGone): `resetView`, `S.gone = {name, what, removed, msg}`, `closeEvents`;
  `S.wt` is kept (controls.renderWorktrees adds a disabled "(no longer on
  disk)" or "(removed)" option), the pane shows the notice (`S.gone.what`,
  also the panel's and the commit picker's words) and an Open button for
  the fallback. A later 410 re-shows the notice; a successful diff load
  clears `S.gone`.
- `unsent.js`: text typed and not sent, kept when its view goes:
  `unsentTexts({draft, cards})` (`[{label, text, tid?}]`) and
  `shelve(list, why)`, which adds them (an item's own `why` wins; the
  same text once) to the 'Not sent' card in `#unsent-slot` at the top of
  the threads panel (read-only boxes, Copy each, Dismiss all), showing
  the panel if hidden. Callers: `data.resetView` (worktree switch, gone
  or removed, the server serving another repo), `panel.setThreads` (a
  card whose thread left the list), `files.remapDraft` (the draft's file
  left the diff). The shelf survives `resetView`. `initUnsent()` (from
  `app.js`): leaving the page with typed text asks first
  (`beforeunload`); on `pagehide` the shelf and the typed texts go to
  sessionStorage (`vr:unsent`) and come back on the shelf after a
  reload ("typed before the page reloaded").
- `actions.js`: thread/job actions (`cardCtx`, `threadAction(t, action,
  run)` (a key's way in: toasts `model.whyNot` or runs), `threadOp`,
  `askThread` (a key's Ask through the card), `resolveThread`
  (`{draft}`: only the card's Resolve menu sends the reply box text),
  `reopenThread` (all toast on success and on failure, nothing when the
  card ignored a repeat), stop (draws the answer's `stopping`), and the
  bulk actions `SEND`, `UPDATE`, `CLEAR`, `VERIFY`: descriptors `{name,
  why(), run()}` (why: '' or the reason it waits, `model.whyPinsHeld` for
  all but Send, which run() toasts instead); `bindAction(btn, d, tip)`
  sets a button's disabled state and tooltip from why() and `busy(name)`;
  each runs one at a time, toasting successes and failures once each;
  Clear N lost is one `POST /api/threads/clear-lost` (the server skips
  threads with a run on them) and its toast offers Reopen for every
  thread it cleared; a resolve toast reads "T-029 resolved" for
  no reason, else "T-029 resolved: Fixed", with Reopen; a failed op
  toasts "Could not <verb> T-029: <reason>" (`OP_VERB`; a reason naming
  the thread reads "it ..."), and a resolve refused because the thread
  was resolved meanwhile (409) re-lists and names the resolution that
  stands ("it was already resolved (Won't fix · Claude)."); with nothing
  to do Space s, Space u and Space a toast one info sentence each
  (`NOTHING`: "Nothing to send.", "Nothing to update: ...", "No changed
  threads to verify."); bulk toasts name
  at most 4 ids (`fmt.idList`); `repinToPick(tid, pick)`; `cardCtx.showSince`,
  `cardCtx.since()` (= `S.since`)).
- `live.js`: `/api/events` (`connectEvents`, `ensureEvents`, `closeEvents`;
  when the EventSource gives up (CLOSED) it runs `refreshWorktrees` and,
  if the worktree is still good, reconnects with backoff; `hello` and
  `since` events go through `setSince(tree)`, which redraws the compare
  switch and every card's live part (Show since Claude follows the
  snapshot's owner); refetches jobs, log, worktrees and the diff (which reloads
  the threads; threads alone in commits mode) when a lost stream reopens;
  a watchdog (`feed`, `HEARTBEAT_MS` 35 s, a little over two of the
  server's 15 s pings) closes a stream that has been silent that long, or
  never opened (a hung server), marks it lost and reopens it with the same
  backoff;
  `setLive(ok, {off})`: the dot, plus the header's `#conn` notice "vr
  server not reachable · retrying" once the stream has been down 2s,
  hidden when it reopens or is turned off (`closeEvents`); a git change
  also refreshes the worktree names), jobs (`S.jobs` holds every
  worktree's jobs; `model.jobFor`/`jobHere` keep a thread's job to
  `S.wt`; `/api/jobs` seeds them without replaying "just finished"
  effects, and an active job held before the request that the list lacks
  ends as `stopped` with "The vr server restarted; this run was lost.";
  `onJob` drops a snapshot whose state ranks below the held one
  (`model.jobRank`: queued 0, running 1, ended 2), so a POST answer that
  arrives after the stream never regresses a job; a state change (not
  from the seeding list) redraws the card's buttons and the panel rows,
  emits 'job-state' (the status line) and re-lists the threads, whose
  `can` says what waits for the run (an ended Fix also reloads the
  diff); `_stream` / `_tools` (`model.toolChip`s) are kept for this
  worktree's jobs only), the header job bar (the running job, else the oldest queued,
  named with its worktree when not this one; "+N queued" counts queued
  jobs; "stopping…" while a stop is pending; updated in place, rebuilt when
  the job, its worktree, thread or mode changes). A resync
  after a lost stream clears card errors that said the server was
  unreachable (`Card.clearConnectionError`).
- `controls.js`: left head: worktree (a gone `S.wt` as a disabled
  option), compare modes ('since Claude' hidden without `S.since` unless
  it is the mode; `setCompare` runs `start()` while no worktree list has
  loaded; while `S.gone` the modes and the Commits menu are disabled,
  their tooltip saying why (the Space c keys press the button and
  toast a disabled one's tooltip: `keys/lists.compare`), commit picker (labels and
  highlights by the full shas; loading and error states; every pick,
  a Shift-Enter range included, closes it), the range label (`base →
  target`; `commitLabel` writes a range 'from → to' too), style (`setStyle` stores the
  setting; `applyStyle` re-renders files to `effectiveStyle()` and marks
  the split button `.paused` when the effective style differs).
- `files.js`: the diff pane: folders, files, `FileDiff` rendering (a file
  whose render or Load diff failed is `f.broken`, rebuilt by the next
  refresh; a failed `loadDiffFiles` redraws the file under an `.fbanner`; a
  file with no body is `f.empty`, its header note in `f.emptyNote`), viewed,
  folds (`aria-expanded` on each toggle), sort, `loadLarge(f)` (a large
  file's diff on request, one at a time; the key layer's fold keys use it
  too). `buildFiles` emits 'files-will-build' before it rebuilds and
  'files' after; with `keepScroll` it keeps the first file on screen at
  its offset (exactly when that file was kept, its header when rebuilt;
  the old scrollTop when it left), not the raw scrollTop. A file not
  viewed at its hash but viewed at another (`viewedAtKey`) is
  `f.changedSinceViewed`: shown, with a 'Changed since viewed' badge
  until marked again. `applySort` gives focus back to a control it moved
  (a Viewed checkbox toggled from the keyboard). A symlink side of a patch
  drops its 'No newline at end of file' (`quietLinkEof`). `expandGaps(f,
  [[index, dir, count?]])` calls the instance's `expandHunk`. `remapDraft` moves the draft to a rebuilt file:
  `ranges.followLines` finds its lines' text nearest their old place
  (toast when they moved); not found, `composer.retargetDraft(nf, null)`
  marks it stale; a stale draft keeps looking, from the file its lines
  were picked in (`composer.draftLinesFrom`), and comes back when a
  later diff shows them ("Your comment's lines are back, at L62"); a
  draft whose file left the diff closes and shelves
  its text. `placeThreads` places a thread by its first line (tag there;
  a range running into folded context is tinted as far as it shows) and
  sets each card's `place`: 'diff', 'ghost',
  'panel' (`model.fileOfThread` is null: file not in this diff, or
  uncommitted lines in a view of commits) or 'unplaced' (no diff loaded;
  nothing says 'not in this diff'). A drag across sides (`onRange`)
  comments on `ranges.sideSpan`'s end-side lines and trims the library
  selection to them. `scrollToFile` relies on the scroll padding (the
  diff pane's, or the page's in the stacked layout) to land below the
  sticky folder header.
- `ranges.js`: line tints (`--range-*` for threads, `--sel-*` for the
  draft) and `T-NNN` tags (a pill in the gutter cell of the first line,
  `::after`; threads starting on the same line share one tag, 'T-038 +1',
  naming the open one; `tagAt` finds one under a click and `tagTarget`
  picks the thread: the named one, or the next on the line when that is
  open), the restyled hover '+'
  (gutter's left edge), the code box's focus ring (a frame over its
  `<pre>`), the code themes' comment grey replaced by `--fg-subtle` /
  `--fg-muted` (inline token colours, hence `!important` in that shadow
  style), the hunk separators on the page's `--sep-bg` / `--sep-fg`, the
  focus ring on the focused column in split view, the trailing "more
  context" row hidden when the last hunk of a partial file reaches
  `meta.newLines` and otherwise relabelled "N unmodified lines", line
  lookup, `lineText(f, side, n)` (a shown line's text, else null),
  `followLines(from, to, side, start, end)` (where those lines are in the
  rebuilt file, or null), `fileLineRows(f)` (a
  file's shown lines in unified order: its hunks plus the unchanged lines
  expanded next to them, read from the library's expanded-hunks map with
  its own rule (nothing while the file is partial, a gap of
  `collapsedContextThreshold` lines or fewer whole); a context row carries
  its old line as `oline`; `run` numbers the blocks shown without hidden
  lines between them), `fileGaps(f)` (the gaps still hiding lines:
  `{index, hidden, above, below}`, index being the library's hunk index for
  `expandHunk`, above / below the runs either side, null at the file's
  ends), `sideLine(row, side)`, `sideSpan(f, from, to, side)` (the
  lines on one side between two diff lines), `showCode` (in the stacked
  layout it scrolls the page to the code only from the diff window).
  `files.afterFileRender(f)` repaints after every render: renderFile's
  first one, and every redraw by the library itself (its `onPostRender`
  'update': an expansion, a unified / split switch), which also emits
  'file-rendered', so the key rows follow an expansion.
- `tree.js`: the file tree; the filter folds case and accents (`fold`,
  `foldQuery`) and maps the match back onto the shown text, so a match across
  folder and name marks its part on each row; a rename's old path matches
  too: its row then shows 'from <old folder>/' (the whole old path when
  the name changed too; `.tfrom`, cut at its start) with the match marked,
  and its tooltip reads 'old → new'. Under a filter a folder row's thread
  badge sums only its matching files (`files.folderCounts(d, files)`).
  `foldFromTree(d,
  collapsed?)` is a folder row's fold (click, Enter, h, l): false, folding
  nothing, while the filter is set. Rows are `tabindex=-1`;
  `keys/lists.paintTree` makes the cursor row the one Tab stop.
- `panel.js`: the threads panel and its card registry; the cursor row
  (else the first) is the list's one Tab stop, and focus on a row follows
  the cursor (a rebuilt row keeps focus); rows are reconciled
  by thread id (rebuilt only when what they show changed; a row's first
  badge is 'Claude queued' / 'Claude running' while a job is on it, its
  second the pin state); the open thread is
  one `.thread.open` block: its row, then its card; `openThread`,
  `setFilter(k, {persist})` (stored under `filterKey(S.wt)`), the cursor
  by id (`S.cursorId`). The filter buttons and the unpinned box are
  updated in place / rebuilt only when their content key changes, since
  `renderPanel` runs between a mousedown and its mouseup (entering the
  threads window). `#panel-note` (above the unpinned box) carries the
  repo-state warning (`.pnote.warn`: `whyPinsHeld`,
  and for a merge that its files show as branch changes) or the
  diff-failed line; while `whyPinsHeld`, Update, Clear N lost and Verify
  N changed are disabled with it as their tooltip. The empty list text,
  with no threads on this branch but `S.otherReviews`, names the branch
  with the most ('feature/rate-limits has 36: check it out to continue
  that review'). A row's `aria-label` is its line 1; its comment lines
  are its `aria-describedby`. A new thread
  list never drops the open thread (it becomes `S.stickyThread`, marked
  'outside filter'). `revealInPanel(el, block)` scrolls the panel only,
  below the sticky header (whose height is kept as `#right`'s
  `scroll-padding-top`) and above the sticky footer while it shows. On
  `layout-will-change` / `layout-changed` it keeps the top thread block
  (the open one when on screen) at its offset below the header.
- `composer.js`: the new-comment draft (opening or closing it emits
  'draft'); `wholeFileAnchor(f)` (line 1, old
  side for a deleted file; null for binary/empty) for '+ Comment'; one save
  in flight (`syncDraft` from `S.draft.saving`: `.posting`, box
  read-only, buttons disabled, 'Saving…'; a failed save re-enables
  Comment only if the draft is not stale); `retargetDraft(nf, range)`
  (the draft on a rebuilt file: its new lines, which clear `stale`, or
  null: `S.draft.stale`, with `S.draft.linesFrom` the file its lines were
  picked in (`draftLinesFrom(d)`), the card says its lines changed and
  Comment is disabled until lines are picked again or come back; text
  and focus kept).
- `card.js`: the thread card (`Card`): the body of an open thread under its
  row (no head of its own); built once and updated in place, including the
  button row and the live-job area. `update(th)` rebuilds the excerpt, pin
  box and conversation only when the thread's JSON changed, so an
  unchanged card keeps its selection, focus and open menu. The 'now'
  excerpt (`nowParts`) fetches the whole file at the anchor's target
  (`cardCtx.fetchFile`) and shows the same
  context window as 'as written'; an old-side 'as written' is labelled
  with `th.src` (the merge base), and its 'now' reads "deleted on the
  branch · as at base <sha>" (never 'unchanged'). A file load answers
  only the latest `renderCode` (`codeSeq`), so a live update that
  leaves the thread unchanged doesn't strand 'loading…'; a failed load
  reads "Could not load the current code: <reason>" with Retry. The pin box: the reason, then the
  buttons, one layout for every pin state, with Repin to selection
  (`updatePick`, on the 'draft' bus event; `cardCtx.pick` /
  `whyNotPick` / `repinTo`, which closes an empty draft once used). A
  thread whose lines were removed shows the nearest current code under
  'now' (`nearParts`); a 404 says the file is not in this view. An empty
  `repin` event (pin.repin on a rewritten commit) is not shown. One request at a time (`run`, `busy`):
  `act`, `resolve`, `ask` and `sendReply` (through `act`) return true /
  false / null (ignored while another is in flight); `setBusy` sets the
  flag and the box's read-only state, and `updateBtns` is the one writer
  of the buttons' disabled state; a card's error clears when
  the thread's status changes; a reply in flight sets `.posting`
  ('Posting…', dimmed box) and the box empties once the comment shows in
  an `update`. A card error carries the ApiError's `job`, and `renderLive`
  drops it once that job is no longer active; 'Fix anyway' shows only for
  an error with `force`. The code label's badge is the pin
  word when the thread is not pinned (none for an open one: its pin box
  speaks; a resolved orphan reads its anchor state), else the anchor state. The Ask
  and Resolve menus hide on a resolved thread; the Ask menu is disabled
  while a run is queued or running on the thread. Every other button
  (its items, Resolve, Reply, Send, the pin box's Resolve as fixed,
  Repin, Ask Claude, Clear, and Repin to selection's aria-disabled) is
  disabled by its action's `model.whyNot` (the server's `th.can`), the
  reason as its tooltip; Send shows only where it applies or a run
  holds it up. The 'now' files are cached per target and path for every
  card until the next diff. A stopped or failed run keeps its streamed text, muted; denials
  are listed and their chips are red; the cost reads `est. $0.23`
  (`model.jobCost`, `COST_NOTE` as its tooltip; the job bar shows none:
  it arrives with the job's end). On a resolved thread the live area
  shows while its job is on, or when that job ended no earlier than the
  resolution (`isExpanded`: state only, so an open page and a reload
  agree); a done Fix lists `edited`, with a
  Show since Claude button only when its job's `since` is the current
  snapshot (`cardCtx.since()`).
- `layout.js`: pane show/hide (`paneShown`, `clickPane`; `togglePane(w)`,
  Space e / Space t, leaves the keyboard window alone on show and moves it
  to the diff only when the pane it was in hides), maximize (pane
  geometry changes go through `reflow`, which emits 'layout-will-change'
  and 'layout-changed' around them), resizers (focusable
  `role=separator`s with `aria-valuenow`, placed in the Tab order by their
  pane; arrows, Shift-arrows, Home / End resize; `setWidth` is the one
  clamp-apply-store path for drags and keys; `applyWidths`: stored
  widths, or the CSS defaults when none is stored, clamped so the diff
  keeps `MIN_CENTER`, right pane first; never re-stored), `initNarrow`
  (`body.narrow` and `S.centerNarrow`, emits 'narrow'; the phone tree fold
  `body.tree-shut`).
- `keys/`: the keyboard layer. `index.js` (`initKeys()`: DOM listeners, bus
  subscriptions; a rebuilt file list keeps an on-screen cursor row at its
  offset, or puts its fallback row (`cursor.locate`) there), `state.js` (`K`, the key layer's state; `L` = `S.layout`;
  `WIN_ZONE` and `winOf(el)`: each window's zone, which a click or focus
  entering it makes the keyboard window),
  `dispatch.js` (tokens, counts, pending sequences (no timeout: the
  which-key popup stays until a key, Esc or a click; Esc with one pending
  only cancels it, and the Shift-Esc capture listener in `index.js` drops
  it too), `nativeKey`: Space / Enter left to a focused button, summary, select or
  checkbox, Enter to a link or input, never on the `CURSOR_ROWS` (tree and
  thread-list rows), `MAPS`, `menuKeys` (inside a `.menu-list`); while the help
  shows every key goes to `hud.helpKey`), `cursor.js` (the diff rows,
  cached until a bus event changes them; a context row carries its old line
  as `oline` (`ranges.fileLineRows` / `sideLine`); the diff cursor, motions, folds (a large file's fold keys load it), viewed,
  visual (`selRange`: the anchor's side and block only; `diffMove` stops a
  selection at hidden lines with a toast; what is highlighted is what
  `c` and `y` take), comment, yank (a thread's old side keeps '(old)');
  `{` / `}` move by block (`run`); `expandAtCursor(all)` (`ze` / `zE`:
  `files.expandGaps` on the gaps next to the cursor's block, or all of a
  file's); `noRows()` / `diffTarget()` word an empty diff window for the
  status line and the verbs (`treeTarget`'s twin);
  `noLines(f, what)` words a bodyless file for `{n}G` and the fold keys; `paint` moves the tree cursor only
  outside the files window), `lists.js` (tree and thread-list cursors (the
  tree's cursor row is its roving Tab stop; following the diff scrolls the
  tree's own pane only; `filterDone` (filter Enter) goes to the first match,
  or with an empty filter keeps the cursor), thread verbs (`curThread`: `K.thread` only while
  its card is open and the diff cursor has not moved (`setCursor` drops it); `noThreads` words the empty cases; `withThread`'s
  hint names keys of the current window; `w` refuses by
  `model.whyNoCode`), tree verbs (`treeTarget`: the cursor's item, or a
  toast from `noFiles` when the tree shows no rows; `treeKeyNow` feeds
  the status line; `treeIndex` falls back from a hidden file to its
  folder), `enter` (a large file's header loads it before the thread it
  stands for), `focusThreadRow`
  (a focused row is the list cursor), `setWin` / `enterWin` (blurs a
  control focused in another window's zone, never a text box)), `hud.js` (which-key, the `?`
  help as a `role=dialog` with focus moved in and back and a close button,
  `helpKey` (its hint text sits beside `HELP_SCROLL`), `winNote`, the
  status line (the thread part reads "Claude running/queued" while a run
  is on it, hinting only what applies) and its `? keys` button), `bindings.js` (every binding; a
  binding may be registered per window with its own description, e.g.
  `{n}G`). Imports the feature modules directly.
- `md.js`: safe Markdown (fences with info strings, de-indented and
  nestable in list items; ATX headings as h4-h6 `.md-h`; thematic breaks;
  code spans; backslash escapes of ASCII punctuation; bold, emphasis,
  strikethrough by CommonMark's delimiter-run rules (flanking, the rule
  of three, a per-kind `bottom` so unmatched runs stay linear); links
  with inline text (no link inside), `<https://>` autolinks and bare
  URLs; lists nested by indentation, a blank line not ending a list, and
  an item interrupting a paragraph only when it has text and, numbered,
  starts at 1; DOM text nodes only). A link's URL keeps
  balanced parentheses (GFM); a bare URL drops trailing punctuation and an
  unopened ')'; only http(s) hrefs. A single newline
  is a soft break (CommonMark); a line ending in two spaces or `\` is a
  hard break, and table (`|`) and quote (`>`) lines keep their lines.
- `style.css`: one file in ordered sections (tokens, base, primitives,
  layout, left, center, threads, overlays, keyboard layer, responsive,
  forced colors). All
  colours, type sizes (11/12/13/14, 16 for the brand), spacing and radii
  (4/6/8/999) are `:root` tokens; the dark block (`prefers-color-scheme`
  and `:root[data-theme=dark]`) redefines colours only. `--diffs-line-height`
  is 20px (= `LINE_H`); `--h-dhead` is read by `keys/cursor.js`. No
  `!important` except `[hidden]`. Stacks under 900px. One single-select
  primitive (`.seg`: compare, diff style, panes, thread filters); controls
  in one row share a height (28px). `--focus` is solid; `--add-fg` /
  `--del-fg` are added / deleted text (counts, status letters, and the
  diff's line numbers on changed rows through
  `--diffs-fg-number-*-override`), legible where the `--add` / `--del`
  line tints are not; the dark line tints mix 60% background into the
  colour. Buttons and seg labels are sentence case. `--seg-bg` /
  `--seg-on` are the seg's ground and chosen segment (dark: `--bg` /
  `--bg-muted`, as raised equals muted there); `.paused` is a dashed edge.
  A file header's `.fmain` is one wrapping line, one line tall: extras
  that would cut the name wrap onto the clipped second line, and `.old` /
  `.dir` have flex-basis 0 (they grow into what is left). `.mini` is a
  one-column grid (`minmax(max-content, 1fr)`), so every excerpt row is
  as wide as the longest. `.c-reply` uses `field-sizing: content`
  (`card.autosize` measures where it is missing). Menu text (hints,
  loading, errors) is `.menu-note`, aligned with the items. A disabled
  `.menu-list > button` is muted (opacity .5, no hover). Text fields and
  selects take the base `:focus-visible` ring (there is no halo token).
  `--stick-top` is what covers the view above the sticky heads (`.dhead`,
  `.fhead`, `.rhead`, `#center::before`, the busy pill): 0, or the sticky
  `#top` under 900px. `#right` is the `threads` container: `.filters`
  with all six buttons shown becomes a 3-column grid under 460px.
  `.jobbar` is a grid (spinner, a text track that may shrink to 0, Stop);
  `.conn` never shrinks above 640px. `.mini-label > .mini-what` is the
  part that gives way (ellipsis; `card.codeLabel` sets its title). The
  help's `.kh-top` holds `.kh-intro` (title and hint, wrapping) and the
  close. Section 11 redraws background / shadow marks under
  `forced-colors: active` with system colours.

`files.js` imports `FileDiff, parsePatchFiles` from
`https://cdn.jsdelivr.net/npm/@pierre/diffs@1.6.4/+esm`.

- Rendering: `new FileDiff(opts).render({fileDiff, containerWrapper})`.
  Pass `containerWrapper` (a plain div), NOT `fileContainer`: the library then
  creates its own `<diffs-container>` custom element whose shadow root adopts
  the stylesheet. A plain div as `fileContainer` renders unstyled.
  Threads are not drawn in the code: `ranges.js` tints their lines through a
  `<style>` it puts into each file's shadow root.
- Options used: `diffStyle`, `lineDiffType:'word-alt'`, `themeType:'system'`,
  `disableFileHeader`, `hunkSeparators:'line-info'`, `enableLineSelection`,
  `enableGutterUtility`, `onLineSelectionEnd(range)`, `onGutterUtilityClick(range)`,
  `loadDiffFiles(fd)` (reads `/api/file` at the diff's
  `base`/`target`; on failure the instance is cleaned up, so the library
  drops the result, and the file is drawn afresh). Range side `additions` = new, `deletions` = old.
- Server fields the UI relies on: diff `{mode, base, target, since, patch,
  files[].{path, oldPath, status, additions, deletions, binary, large, hash, newLines}}`;
  thread `anchor.{state, path, lines, target}`, `src`, `dirty`, `changedSinceComment`,
  `suggestCommit`, `waitingOn`, `sent`, `intent`, `lastAuthor`, `resolution.by`; job events
  `{type:"job", job_id, thread_id, state, job?, text_delta?, tool?: {name, summary, id, denied}}`
  and job dicts `{id, thread_id, mode, state, started, cost, turns, denials,
  tools, text, error, action, edited, late}`; `{type:"since", tree}`; `{type:"changed", what}`.
- Creating a thread posts `rev = diff.target`, `base = diff.base`; reads
  re-list `/api/threads?target=&base=` with the diff's own shas.
- localStorage (try/catch, per viewer): `vr:viewed:<path>:<hash>`,
  `vr:diffStyle`, `vr:filter`, `vr:hide-left`, `vr:hide-right` (pane toggles,
  keys Space e / Space t), `vr:sort`, `vr:fold:<dir>`, `vr:w-left`,
  `vr:w-right`. The diff style comes from the store only, never the URL; phone
  widths render unified without changing it.
  Key bindings: `vr-ui/keys/bindings.js` (`?` in the UI).
- Composer and reply box: Ctrl/Cmd+Enter submits; plain Enter is a newline.
  Thread updates keep focus/selection in a card's textarea.
- Bus events: `files`, `tree`, `threads`, `file-rendered`, `repaint`,
  `mouse-line`, `file-cursor`, `set-win`, `max-toggled`, `open-thread` (tid,
  or null on close; emitted after the diff scroll starts), `fold` (f: a file
  folded or unfolded), `reset` (worktree switch), `narrow` (the 900px
  breakpoint or the diff pane's `SPLIT_MIN` was crossed; files re-render to
  `effectiveStyle()`).
- "Ask Claude to verify" posts `mode: verify`; "Verify N changed with Claude" (Space a)
  posts it for each thread `changedToVerify` selects: open, pin state
  `outdated`, someone's turn (`waitingOn` not `none`), Claude not the last
  author, and no job queued/running. The UI does not read
  `changedSinceComment`. URL: `?wt=&mode=&from=&to=` (history entries per picked view; `popstate`
  re-reads it).
