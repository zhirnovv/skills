# vr module contract

Public APIs of the `vr` package. Keep this current when adding or changing a
public function, CLI verb or HTTP route. Python 3.12 stdlib only.

Conventions: `wt` is any path inside a git worktree. Line ranges are
`[start, end]`, 1-based and inclusive. `"worktree"` (`gitx.WORKTREE`) is a
pseudo-rev that every gitx/anchor function taking a rev turns into a
`snapshot()` tree. Env: `VR_BASE` (base ref; default: the repo's default branch, see `base_ref`),
`VR_ARCHIVE_DIR` (archive root, default `~/.local/share/vr/archive`).

## vr/gitx.py

All git calls run with `GIT_OPTIONAL_LOCKS=0`; nothing changes a worktree's index, HEAD or refs.

| Function | Description |
|---|---|
| `GitError(Exception)` | Raised when git exits nonzero; `.code`, `.stderr`. |
| `run(wt, args, *, env=None, input=None, check=True, text=True, errors="replace") -> str` | Run `git args` in wt and return stdout (bytes when `text=False`; `errors` is the decoding's error handler: `"surrogateescape"` keeps undecodable bytes, for id patches). |
| `ok(wt, args) -> bool` | True when the git command exits 0. |
| `toplevel(wt) -> str` | Absolute worktree root. |
| `git_common_dir(wt) -> str` | Absolute git common dir (shared by all worktrees). Cached per `realpath(wt)` (one `rev-parse` also giving `git_dir`), checked against a `stat` of `wt/.git` (no git call; a repo re-created at the path has another); `run` drops the entry only when a git call there says "not a git repository" (an expected failure, e.g. a missing base ref, keeps it). |
| `main_worktree(wt) -> str` | Realpath of the repo's main worktree (the common dir's parent; for a bare repo, the common dir). |
| `git_dir(wt) -> str` | Absolute per-worktree git dir (`--absolute-git-dir`), cached with `git_common_dir`. |
| `git_path(wt, name) -> str` | Absolute per-worktree git path (`index`, `HEAD`, ...). |
| `list_worktrees(repo) -> [{path, head, branch, detached, bare}]` | `git worktree list --porcelain`; `branch` is short (`refs/heads/` stripped) or None. |
| `repo_state(wt) -> {op, branch, unmerged} \| None` | The operation stopped half way in wt, read from its git dir: `op` is `rebase` (`rebase-merge/`, `rebase-apply/rebasing`), `am`, `merge` (`MERGE_HEAD`), `cherry-pick`, `revert`, `bisect` (`BISECT_START`), or `conflict` (unmerged index entries with no operation file); `branch` is the branch a rebase rewrites or a bisect started from (else None); `unmerged` the sorted paths with conflict stages (`ls-files -u`). None when nothing is in progress. |
| `current_branch(wt) -> str \| None` | Short branch name; None when detached. |
| `rev_parse(wt, rev) -> str` | Full sha of a commit/tree/blob rev; GitError if unknown. |
| `commit_sha(wt, rev) -> str` | Full sha of the commit rev names (`rev^{commit}`); GitError if it names none. |
| `is_ancestor(wt, a, b) -> bool` | `merge-base --is-ancestor a b`, cached in memory when both are full shas (a commit's history never changes). |
| `on_branch(wt, sha, base, head_rev="HEAD") -> bool` | sha is in base..head_rev: reachable from head_rev and not from base (None: reachable is enough). The commits view and thread creation keep to it. Pass a head sha to hit `is_ancestor`'s cache. |
| `short(sha) -> str` | The 7-character form (`''` for None). |
| `head(wt) -> str \| None` | HEAD sha; None in a repo with no commits. |
| `exists(wt, rev) -> bool` | Object exists. |
| `base_ref(wt=None) -> str` | The thread's `using_base`, else `$VR_BASE`, else the first that exists of: what `refs/remotes/<base_remote>/HEAD` names, `<remote>/main`, `<remote>/master`, `main`, `master`; else `main`. Without `wt`, `$VR_BASE` or `main`. Detection is cached per worktree for 5 s. |
| `valid_base(ref) -> str` | `ref`, else `ValueError` "bad base '…'" (empty, over 255 chars, starts with `-`, whitespace or control characters). Existence is not checked: an unknown base makes `merge_base` fall back to the root commit. |
| `using_base(ref)` | Context manager: `base_ref()` returns `ref` in this thread while it is open (None: no override; `valid_base` checks `ref` when it is built). The server opens one per request, the CLI one per command. |
| `branch_refs(wt, limit=500) -> [str]` | Local and remote-tracking branches (short names), newest commit first, remote `HEAD` symrefs left out. |
| `base_remote(wt) -> str \| None` | `origin` if the repo has it, else the first remote `git remote` lists; None without remotes. |
| `merge_base(wt, base=None, head_rev="HEAD") -> str \| None` | Merge-base with base (default `base_ref()`); falls back to HEAD's root commit when the ref is missing or unrelated. |
| `base_found(wt, base=None, head_rev="HEAD") -> bool` | False when `merge_base` fell back to the root commit. |
| `merge_base_found(wt, base=None, head_rev="HEAD") -> (sha \| None, bool)` | Both of the above from one `merge-base` call. |
| `snapshot(wt) -> str` | Tree sha of the working tree incl. untracked files (.gitignore applies), built on a temp copy of the index. Real index untouched. Single-flight per worktree: a call made while another runs for the same `realpath(wt)` waits and returns that call's tree (or its error); an edit after the running call started is seen by the next call. |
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
| `empty_tree(wt) -> str` | The empty tree's sha in wt's object format (cached). |
| `clear_caches()` | Forget the id, unit, rev-list and ancestry caches (tests). |
| `line_counts(wt, rev, paths) -> {path: int}` | Line count of each path's blob at rev (commit, tree or `"worktree"`), from one `cat-file --batch`; a last line without a newline counts; paths missing at rev (or holding a newline) are left out. |

### Change identity (the viewed history's keys)

A **unit** is one file's change in one commit, or between two trees:
`{path, oldPath (== path unless renamed), status (added|modified|deleted|renamed|type-changed), pid, core}`.
`pid` is the unit's identity: `git patch-id --verbatim` of its chunk
(`--stable` on git < 2.39, remembered after the first failure), or the
**blob-pair id** `"b:" + sha1(status\0oldPath\0path\0oldMode\0newMode\0oldBlob\0newBlob)`
for lockfiles (either path), units with an old or new blob over `BIG_BLOB`
(1 MiB), and any unit patch-id names nothing for. Every pid matches
`^(?:b:)?[0-9a-f]{40,64}$`. `core` (None for blob-pair ids and chunks with
no `+`/`-` line) matches a unit rebased with only its context changed.

Pinned settings, so user config never changes an id: `PID_CFG` (`-c`
pairs: myers, indent heuristic, `interHunkContext=0`,
`suppressBlankEmpty=false`, `renameLimit=1000`, `relative=false`,
`submodule=short`, `log.showSignature=false`, `log.showRoot=true`) and
`PID_DIFF` (`--no-color --no-ext-diff --no-textconv --no-relative
--submodule=short -M -U3 --src-prefix=a/ --dst-prefix=b/ -O/dev/null`),
shared with the shown patch (`server.build_diff`). Id patches
(`patch_ids`, `commit_units`) add `ID_CFG` (`PID_CFG` plus
`core.abbrev=40`, so `index` lines and remerge conflict labels never
change length as the repo grows, and `core.attributesFile=/dev/null`),
`ID_DIFF` (`PID_DIFF` plus `--full-index`) and `pid_env(wt)`
(`GIT_ATTR_SOURCE=<empty tree>`: a worktree's `.gitattributes`, e.g.
`-diff`, never changes an id; git >= 2.40, older git ignores it; the
common `info/attributes` still applies). They read the patch as bytes
(`errors="surrogateescape"`), so a non-UTF-8 change hashes as it is;
`pair_chunks` matches such a path in the form raw entries decode it.
Pathspecs are top-relative (`:/`, `:(top,...)`), so a `wt` inside a
subdirectory gets the same ids. `LOCK_EXCLUDES` (`:(top,exclude,glob)**/<name>`
for each of `LOCKFILES`) leave lockfiles out of every id patch; big units
are left out by literal path (`_big_excludes`).

**Pairing.** In every producer (`patch_ids`, `commit_units`,
`server.build_diff`) each chunk of `split_patch` is paired with its raw
entry by the path in its header (`+++ b/<p>`, else `rename to <p>`, else
the `diff --git` b-side; C-quoted names unquoted), never by order. A chunk
with no entry is dropped (remerge header-only chunks); an entry with no
chunk gets the blob-pair id. **Invariant (tested):** for a non-merge
commit `c`, `commit_units(c).files` equals the `{path, pid, core}` of
`build_diff(parent(c), c)` and of `patch_ids(parent(c), c)`.

Caches are module dicts under one lock, keyed by object shas only
(content addressing makes them repo-independent): `patch_ids` LRU 512,
`commit_units` per sha (cleared past 50 000), `rev_list` (cleared past 1024).

| Function | Description |
|---|---|
| `PID_CFG`, `PID_DIFF`, `ID_CFG`, `ID_DIFF`, `BIG_BLOB`, `LOCKFILES`, `LOCK_EXCLUDES`, `STATUS_WORDS` | Above. `LOCKFILES` moved here (`server.LOCKFILES` is an alias). |
| `pid_env(wt) -> dict` | `{"GIT_ATTR_SOURCE": empty_tree(wt)}` for id computations (above). |
| `is_lockfile(path) -> bool` | Basename in `LOCKFILES`. |
| `aid(email, epoch) -> str` | `sha1(lower(email) \0 epoch)[:16]`: the "logical commit" identity (amend, rebase and cherry-pick keep the author). Collides (split commits, scripted history); only used with other evidence. |
| `tree_of(wt, rev) -> str` | `rev^{tree}`. |
| `rev_list(wt, include, exclude=(), limit=2000) -> [sha] \| None` | `rev-list --topo-order` newest first; None when over `limit`. Cached when every rev is a full sha. |
| `graph(wt, base, head_rev="HEAD", limit=1000) -> (nodes, truncated, hidden)` | `log -z --topo-order -n limit+1 base..head_rev` (just head_rev when base is falsy): `[{sha, short, parents: [sha], subject, body (`%b` with trailing blank lines dropped; '' when none), note (Markdown from refs/notes/vr or ''), author, date (ISO author date), aid, merge}]`, newest first, every parent after its children. `truncated` when over limit; `hidden` is then the count left out (one `rev-list --count`). `-n` cuts topo order, so every commit on a path between two shown commits is shown. |
| `refs(wt) -> {sha: [{name, kind}]}` | `for-each-ref` over `refs/heads`, `refs/tags` (annotated tags peeled) and `refs/remotes` (`*/HEAD` skipped); `kind` `branch`, `tag` or `remote`; `name` short. |
| `split_patch(text) -> [chunk]` | Per-file chunks in order; text before the first `diff --git` is dropped; a type change's two sections (same header line) stay one chunk. Moved from `server._split_patch` (alias kept). |
| `chunk_path(chunk) -> str`, `unquote(s) -> str` | The pairing path of a chunk; a C-quoted git path decoded. |
| `diff_raw(wt, base, target) -> [entry]` | `diff -z --raw --no-abbrev -M` (pinned): `[{status (letter), path, oldPath, oldMode, newMode, oldBlob, newBlob}]`. |
| `blob_sizes(wt, shas) -> {sha: int}` | One `cat-file --batch-check`; null shas and non-blobs (submodule commits) left out. |
| `core_id(chunk) -> str \| None` | Pure Python: sha1 over the chunk's `diff --git`, mode, new/deleted-file, rename/copy, `---`/`+++` lines and its `+`, `-`, `\` body lines (hunk line counts tell body from header); `index`, similarity, `@@` and context lines are left out. None with no `+`/`-` line. |
| `blob_pair_id(entry) -> str` | The `b:` id above. |
| `pair_chunks(entries, chunks) -> [(entry, chunk \| None)]` | The pairing above. |
| `patch_id_list(wt, chunks) -> [pid \| None]` | One `patch-id` call; a synthetic `commit <i:040x>` line before each chunk gives one id per chunk. |
| `assign_ids(wt, groups, sizes) -> [[unit]]` | groups of `(entry, chunk)` pairs to units, one `patch-id` call for all; the blob-pair rules above. |
| `patch_ids(wt, base, target) -> [unit]` | Units of base..target (resolved shas; a snapshot is a tree sha): `diff_raw`, `blob_sizes`, one pinned `diff` (lockfiles and big units excluded), pairing, ids. Cached by `(base, target)`. The worktree pseudo-node and the uncommitted unit use it. |
| `commit_units(wt, shas) -> {sha: {aid, merge, files: [unit] \| None}}` | Units of each commit: a non-merge against its first parent (a root against the empty tree), a merge as its remerge-diff (only what was resolved by hand; a clean merge has `[]`). `files` is None (unknown) for an octopus merge, and for every merge when `--diff-merges=remerge` is not available (git < 2.36: detected from the error, then `--diff-merges=off`). Only uncached shas are computed, in batches of ≤ 200: (a) one `log --stdin --no-walk=unsorted -z --raw --diff-merges=remerge` with `%H %P %ae %at` (a NUL-token parser; the octopus warning git prints on stdout is skipped); (b) `blob_sizes`; (c) `log --stdin --no-walk=unsorted -p` (pinned, lockfiles excluded) over the commits with entries, ≤ 32 MiB estimated patch per call, a commit with a big unit alone with its big paths excluded; output split on `commit <sha>` lines **by sha** (a commit whose every file is excluded is not printed); (d) one `patch-id` over every chunk. The returned dicts are the cache's: do not change them. |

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
| `info(wt, th, live=None) -> {pin, path, lines, anchorState, repinTo, why, fileExists}` | `why` for an orphan ends "the code is still there" (anchor current/moved) or "its code changed (86% similar)". `pinned`/`outdated` when `depends_on(th)` is an ancestor of HEAD or None (anchor current/moved vs changed/not found), `orphan`/`lost` when not (code found vs not). `fileExists`: the file is at the live target (`cat-file -e`). `repinTo` only for orphans whose code is the same or `similarity >= REPIN_RATIO` (0.8). `live` = `live_targets(wt)`: worktree snapshot (new side), merge-base (old side), head. |
| `pin_of(wt, th, live=None) -> str` | `info(...)["pin"]`; a GitError reads as `lost` (as the server's thread view does). |
| `why_held(wt) -> str` | '' unless `gitx.repo_state(wt)` reports an operation stopped half way (a bisect included): then "a rebase is in progress, so pin states are provisional until it is finished or aborted" ("files are unmerged, so … until they are resolved" for `conflict`). `repin`, `sync`, `auto_repin`, `why_not_discard` and `/api/threads/clear-lost` refuse with it. |
| `why_not_discard(wt, th, held=None, p=None) -> str` | '' unless th is open, unbroken and pinned (then `why_not("discard", …)`), or "Not cleared: " + `why_held`; `held` and `p` (th's pin state) are computed when not given. `server.why_not("discard")` and the CLI's `discard` / `resolve --kind discarded` use it. |
| `NEEDS`, `why_not(action, th, p) -> str` | The pin states each action applies to: only `discard`, for outdated, orphan and lost. `why_not` is '' when `p` fits, else "T-005 is pinned to its code: resolve it instead of clearing it". The server reports it per thread in `can` (`server.why_not`). |
| `repin(st, th, author, lines=None, path=None, body=None, held=None, tree=None, expect=None)` | `anchor.capture` at lines (default: `info`'s lines) on HEAD (new side: against `tree`, the worktree snapshot lines were read in, when given), then store op `repin` with a note "Repinned: old → new", each `path:lines @ sha7` plus " (uncommitted)" for a dirty anchor; when the two read the same, "Repinned to the code now at new"; no text at all when only the commit differs (same path, lines, dirty flag and snippet: an amend or rebase). `store.StateError` (a 409 refusal) when there is nowhere to put it (no lines found, `anchor.capture` refuses the range), "T not repinned: PATH changed during the pass; run it again" when `expect` (the lines' text in that snapshot) is given and the captured snippet differs (nothing written), or "T not repinned: " + `why_held` (`held=""`: the caller checked it). |
| `sync(st, author="user", *, dry=False, near=False, suggest=True) -> report` | One pass over `st.list()` against one `live_targets` (`vr sync`; the page's Repin N via `auto_repin`). Raises `store.StateError` "Nothing synced: " (with `near`, "Nothing repinned: ") + `why_held` before reading any thread. Skips resolved threads; broken ones go to `broken: [{id, error}]`; an `info` that raises (GitError, ValueError, KeyError) goes to `failed: [{id, error}]`. Per open thread by `info`: pinned (anchor current or moved) counts as `ok`, no write; an orphan with `repinTo` and anchor current/moved is repinned (with `near`, also one ≥ `REPIN_RATIO` similar); any other orphan goes to `orphan` (with `repinTo`, null when the code is not found); `outdated` and `lost` go to their lists; nothing is resolved. Each repin takes `st.lock()`, re-reads the thread and re-checks `info`: a thread resolved meanwhile is dropped (and uncounted), one no longer placeable is classified instead; the write is `repin` with `tree` = the pass's snapshot and `expect` = the text at `repinTo` there, and `why_held` re-checked, so a file saved or a rebase started mid-pass fails that thread instead of pinning it to other code; a StoreError/GitError/ValueError on the write goes to `failed` and the pass goes on. `dry` writes nothing and lists the would-be repins. Report: `{wt, key, head (short sha \| null), dry, counts: {open, ok, repinned, outdated, orphan, lost, failed, broken}, repinned, outdated, orphan, lost, failed, broken}`, lists by thread id, no `ok` list. Items: `{id, path, lines (now; null when not found), was ("a-b", stored), anchorState, intent, waitingOn, sent, title (store.first_line)}`, plus `from`/`to` ("path:a-b") for `repinned`; `why`, `fileExists` and (with `suggest`) `suggestedCommit` for `outdated`; `why`, `repinTo` for `orphan`; `why` for `lost`. |
| `suggest_commit(wt, th, live=None, i=None) -> str \| None` | A hint for an open new-side thread whose pin is `outdated` or anchor `changed` (`i` = its `info`, computed when not given): `anchor.suggest_resolving_commit` against the live worktree (short sha or `"worktree"`); None otherwise or on a git/parse error. Never grounds to resolve. |
| `auto_repin(st, author="user") -> {repinned, failed}` | The page's Repin N: `sync(st, author, near=True, suggest=False)`'s repinned ids (orphans whose code is the same or ≥ 0.8 similar) and its `failed: [{id, error}]` (a repin that raised is reported, not dropped); `store.StateError` "Nothing repinned: " + `why_held`. |

## vr/store.py

Layout: `<toplevel>/project/reviews/<key>/threads/T-NNN-slug.md` (a legacy `runs/` beside it is ignored),
mirrored to `$VR_ARCHIVE_DIR/<worktree-dir-name>/<key>/threads/`. Key =
branch with `/` -> `__`; when HEAD is detached by a stopped rebase or a
bisect, the branch named in `rebase-merge/head-name`, `rebase-apply/head-name`
or `BISECT_START`; else the worktree dir name. Lock:
`flock` on `<git-common-dir>/vr.lock` (`flock(path)`, shared with the
viewed history).

Thread dict (as returned by `Store.get/list/apply`):

```
{
  # stored (front matter)
  id: "T-001", status: "open"|"resolved",
  path, side, lines, commit, dirty, src, binary?, snippet, before, after,   # anchor (binary only when true)
  resolution?: {by, kind: manual|code-change|answered|wontfix, commit: sha|"worktree"|null, comment: "cN", at},
  claude_session?: str (terminal session that wrote as claude; never resumed),
  claude_job_session?: str (legacy: an old headless job's session; read and kept in place, never written),
  created: ISO-Z,
  ...any extra hand-written front-matter keys (kept on rewrite),
  comments: [{id: "c1", author: "user"|"claude"|name, at: ISO-Z,
              events: ["sent"|"resolve"|"reopen"|"repin"|"ask-answer"|"ask-fix"|"late"], run: "R-0007"|None, body: str}],
              # ask-answer, ask-fix, late and run are legacy (old headless jobs): read, never written
  # runtime / derived, never written
  file: abs path, broken: False,
  lastAuthor: str|None,
  waitingOn: "user"|"claude"|"none",   # none when resolved; else claude unless claude spoke last
                                       # (repins and body-less resolve/reopen events don't count)
  intent: "question"|"change",         # first body has "??" or ends with "?"
  sent: bool,                          # open, and a "sent" event with no claude comment after it
                                       # (claude's bookkeeping, a repin or bare resolve, doesn't count)
}
```

A file that does not parse is returned as `{id, file, broken: True, error}`
(id from the file name) and is never dropped. Anchor state is NOT part of
the thread dict; callers run `anchor.resolve(wt, thread, target)` on it.

| Function | Description |
|---|---|
| `Store(wt, key=None)` | Review of one worktree. Attrs: `wt`, `key`, `dir`, `threads_dir`, `archive_dir`, `lock_path`. |
| `Store.apply(op, author, at=None) -> thread` | The single write path: flock, re-read, apply one op, atomic replace, mirror to archive. `author` matches `[\w.@+-]+`. Raises StoreError; StateError when the op does not apply to the thread as it stands (resolve on a resolved thread, reopen on an open one). Ops below. |
| `Store.list() -> [thread]` | All threads sorted by id, broken rows included. |
| `Store.get(tid) -> thread \| None` | One thread (may be a broken row). |
| `Store.path_of(tid) -> str \| None` | File of a thread. |
| `Store.read_file(path) -> thread` | Parse one file. A broken row `{id, file, broken: True, error, problems}` when it does not parse or `lint` finds problems (bad lines, status, side, resolution…): nothing downstream trusts a field that failed the lint, and `apply` refuses to write it. |
| `Store.check() -> [{id, file, problems: [str]}]` | Every file's problems (`vr check`): the broken row's `problems`, plus a file name / id mismatch and duplicate ids; empty when clean. |
| `Store.restore(overwrite=False) -> [tid]` | Copy archived files back into threads/ (`vr restore`). |
| `Store.lock()` | `flock(self.lock_path)`: the flock as a context manager. Reentrant within a thread (a depth count per lock path), so a caller can hold it across a read, a check and `apply` calls (e.g. `r_send_open`, `r_sent`). |
| `flock(path)` | Context manager: exclusive `fcntl.flock` on path (created if missing), reentrant per thread and path. `Store.lock` and `viewed.append`/`compact_at`/`restore_at` use it on `<git-common-dir>/vr.lock`. |
| `paused_branch(wt, gitdir=None) -> str \| None` | Branch of a stopped rebase (`rebase-merge/head-name`, `rebase-apply/head-name`) or bisect (`BISECT_START`) in wt, read from its git dir (`gitdir`, else `gitx.git_dir`); None otherwise. `_paused_branch` is an alias. |
| `open_store(wt, key=None) -> Store` | Same as `Store(...)`. |
| `review_key(wt) -> str` | Review key for the worktree. |
| `Store.other_reviews() -> [{key, branch, threads}]` | The worktree's other review folders (other branches) holding thread files, by key; `branch` is the key with `__` read back as `/`; `threads` counts files. |
| `archive_root() -> str` | `$VR_ARCHIVE_DIR` or `~/.local/share/vr/archive`. |
| `parse_thread(text) -> dict` / `dump_thread(th) -> str` | File <-> dict (no derived fields). ParseError on bad input. |
| `derive(th) -> th` | Add lastAuthor/waitingOn/intent/sent in place. lastAuthor skips bookkeeping comments: a repin, a (legacy) `late` reply (a headless job's reply written after a newer user comment), or a resolve/reopen event with no body (so resolve + reopen restores the turn); a bare `sent` is a handoff and counts. `dump_thread` writes no display copy of a binary snippet. |
| `first_line(th, n=70) -> str` | The first line of the first non-empty comment, cut to n chars ("..." included). `vr list` rows and `pin.sync` titles. |
| `why_not_send(th) -> str`, `can_send(th) -> bool` | Why "Send to Claude" doesn't apply ('' when it does): open, not broken, not sent, not waiting on the user. `server.why_not("send")` is this. |
| `lint(th) -> [str]` | Problems in a parsed thread. |
| `escape_body(s)` / `unescape_body(s)` | Backslash-escape body lines matching `^\\*## c\d`. |
| `dump_value(v)` / `parse_value(s)` | Front-matter value: plain scalar when unambiguous, else one-line JSON. |
| `atomic_write(path, text)` | Temp file in same dir, fsync, `os.replace`. |
| `slugify(path) -> str`, `now_iso() -> str` | Helpers. |
| `StoreError`, `ParseError(StoreError)`, `StateError(StoreError)` | Errors. `StateError(msg, data=None)` is the one refusal type (the op or action doesn't apply to the thread as it stands: store ops, `server.why_not`, `pin.repin`/`auto_repin`); the server answers 409 with `{error: msg, **data}`. |
| Constants | `EVENTS` (with the legacy `ask-answer`, `ask-fix`, `late`), `STATUSES`, `RES_KINDS`, `HEADER_RE`, `KEY_ORDER` (front-matter order; keeps the legacy `claude_job_session`). |

`apply` ops (`{"op": ..., ...}`); every op may also carry `claude_session`
(set only if the thread has none). `run` (legacy) tags a comment with an
old headless job id; nothing sends it now. Any other op (the old `set`
included) is a StoreError:

| op | Fields | Effect |
|---|---|---|
| `create` | `body`, and `anchor` (from `anchor.capture`) or bare `path`, `lines`, `side`; `events?`, `run?` (legacy) | New `T-NNN` (highest in threads/ and archive + 1), status open, comment c1. |
| `comment` | `thread`, `body` (non-empty), `events?`, `run?` | Append a comment. |
| `event` | `thread`, `event`, `body?`, `run?` | Append a comment carrying one event (e.g. `sent`). |
| `resolve` | `thread`, `kind` (default manual), `commit?`, `body?`, `run?` | status resolved, resolution {by: author, kind, commit, comment, at}, `[event: resolve]`. StateError if already resolved. |
| `reopen` | `thread`, `body?` | status open, resolution removed, `[event: reopen]`. StateError if already open. |
| `repin` | `thread`, `anchor` (from `anchor.capture`), `body?`, `run?` | Replace the anchor fields; append `[event: repin]`. Repin comments don't count toward `waitingOn`. |

File format: see DESIGN.md §3.4. Comment header
`^## (c\d+) · (\S+) · (\S+Z)( \[(event|run): [\w-]+\])*$`. Headers are
recognized outside code fences before the first comment (the display
block); after the first comment every matching line is a header, and a
line starting `## c<digit>` that is not a valid header makes the file
broken (written bodies are always escaped).

## vr/viewed.py

The viewed history: which units the reviewer has read, shared by every
worktree of a repo. Stdlib only.

**Files.** Log `<git-common-dir>/vr/viewed.jsonl` (`log_path(common)`;
`vr/` created on first write). Mirror
`<archive_root()>/_repos/<name>-<sha1(realpath(common))[:8]>/viewed.jsonl`
(`mirror_path(common)`; `name` is the main worktree's directory name),
appended best effort (`OSError` swallowed); its first write copies the
whole log. Lock: `store.flock(<common>/vr.lock)` (`lock_path(common)`).

**Line format.** One JSON object per line (`ensure_ascii=False`, compact
separators): `{"n", "t" (ISO-Z), "op": "mark"|"unmark", "path", "pid",
"ctx"?}`. `n` is strictly increasing over the repo, one per event; the
log's **rev** is the `n` of its last event (0 when empty or missing).
`ctx` keys with a null value are left out: `branch` (current or paused
branch), `wt` (worktree dir name), `view` (`worktree|head|commits`; a legacy `since` in old lines still reads),
`from`/`to` (full shas or `worktree`), `unit` (a commit sha or `worktree`,
when the key is a unit), `aid`/`core` (the unit commit's, from
`gitx.commit_units`), `implied: true` (marks the page writes on its own).
A compacted log starts `{"n": rev, "op": "rev"}`, then one line per key
ever touched, ordered by `n`: `{"n", "op", "path", "pid", "fold": {core,
aids, branches, wt_branches, views: [[view, branch]]}}`, which sets the
record wholesale.

| Name | Description |
|---|---|
| `Rec` | One key's folded state (immutable): `on` (last op was mark), `n` (its last event, kept after an unmark), `core`, and sets unioned over its marks since the last unmark: `aids`, `branches`, `wt_branches` (branches of marks with `ctx.unit == "worktree"`), `views` ((ctx.view, ctx.branch) of marks with no unit). A mark adds to the sets; an unmark clears them. |
| `Fold` | `rev`, `keys {(path, pid): Rec}`, `on_by_path {path: frozenset(pid)}`, `tail` (last `TAIL` = 1000 events as `(n, op, path, pid)`). A fold handed out by `load_at` is never changed afterwards (new lines produce a copy), so readers need no lock. Methods: `apply(ev) -> bool`; `seen(path, pid)`; `last_n(path, pid)` (0 when never touched); `alias(path, pid, aid, core, exclude) -> (path, p) \| None`; `rb_unit(path, pid, aid, exclude)`; `rb_worktree(path, pid, branch, exclude)`; `rb_view(paths, pid, view, branch)`; `since(rev) -> [(n, op, path, pid)] \| None` (events after rev; None when the tail no longer reaches rev + 1). The rules are DESIGN.md "Viewed". |
| `load_at(common) -> Fold`, `load(wt)` | The fold, cached per log path. Same inode and not shrunk: reads only the new bytes, applies complete lines (a trailing partial line is not consumed), and refolds from zero when the byte before the old offset is not a newline or the first new event's `n` is not `rev + 1` (inode reuse); a new inode or a shrink refolds. Unparseable complete lines (torn writes) are skipped with one stderr note. A missing log with a mirror present is restored first (`restore_at`). |
| `rev_at(common) -> int` | `load_at(common).rev`: a stat when nothing changed (no git call). |
| `restore_at(common) -> bool` | Under the lock, copy the mirror to a missing log (`store.atomic_write`). Deleting the log alone does not clear the history. |
| `append(wt, op, keys, ctx_for, client=None, common=None) -> (n0, rev)` | Under the lock: load, number the events `n0 = rev + 1 …`, one `os.write` with `O_APPEND` (a `\n` first when the file does not end with one, so a torn line is skipped alone), `fsync`, the same bytes to the mirror, reload; then `compact_at` when the log or the mirror is over `MAX_BYTES` (16 MiB). `keys` are `{path, pid, unit?}`; `ctx_for(key)` returns its ctx. |
| `compact_at(common) -> Fold`, `compact(wt, max_bytes=MAX_BYTES) -> bool` | Rewrite the log and the mirror (same bytes, each atomically) as the compacted form; fold and rev unchanged. `compact` acts only past `max_bytes`. |
| `compact_text(fold) -> str` | The compacted bytes. |
| `branch(wt) -> str \| None` | `gitx.current_branch(wt) or store.paused_branch(wt)`. |
| `view_units(wt, mode, base, target, *, frm=None, to=None, mb=None) -> view` | `{commits: [sha] newest first \| None, uncommitted: [unit] \| None, single: sha \| "worktree" \| None, branch_set: [sha] \| None, mode}`: the units a view's diff is made of (DESIGN "Viewed", table). `branch_set` B = `rev_list(HEAD, ^mb)`. `commits` is None (no pieces) for any other mode (a legacy `since` in the log), with no HEAD, over the rev-list cap, when any commit is outside B (except a single non-merge commit view, checked by `commit_range`), or when any commit's units are unknown. `covers`: when `commits` became None for a view that had a commit list, `{commits: [the ones in B with known units], uncommitted}` (None when both are empty): the units a mark there writes too. |
| `review_files(wt, files, view, fold, branch) -> files` | Sets `f["review"]` on each `build_diff` file (and drops its internal `core`): `{pid, unit, seen, n, rb, pieces, covers}` (shape under the routes). Pieces: walk the uncommitted unit first, then the view's commits newest first; a unit whose `path` or `oldPath` is a tracked name is a piece; at a rename the tracked name becomes the old path, at an add the name stops being tracked. `covers`: the same walk over `view.covers` (views without pieces only). `exclude` = the keys of every unit of every commit in B. A unit state is `{seen, n, rb, via, adopt}`; `adopt` (commit units only): the key is on but its record lacks this commit's aid (or core). |
| `graph_payload(wt, limit=1000, uncommitted=True) -> dict` | `/api/graph`'s payload; `uncommitted=False` skips the snapshot (`worktree` None, `worktreeChecked` false). |
| `PID_RE`, `MODES`, `MAX_BYTES`, `TAIL` | Constants. |

## vr/__main__.py

`python3 -m vr` calls `vr.cli.main()` and exits with its return value (exit 2 if `vr/cli.py` is missing).

## vr/cli.py and bin/vr

`bin/vr` (sh) resolves its own path through symlinks and runs
`python3 -m vr "$@"` with `PYTHONPATH=<plugin root>`. `cli.main(argv=None) -> int`.

Global options, accepted before or after the verb: `--json` (machine output;
errors print `{"error": msg}` on stdout plus `vr: msg` on stderr, exit 1),
`--wt PATH` (default: the git worktree containing cwd; outside one, verbs that need a worktree fail with "… is not inside a git worktree; cd into one or pass --wt PATH"),
`--base REF` (the diff base for this command, through `gitx.using_base`; `open` also puts it in the page URL as `&base=REF`; a bad ref exits 2 with `--base: bad base …`),
`--as user|claude` (default `claude` when `$CLAUDECODE=1`, else `user`).
Writes by `claude` pass `$CLAUDE_CODE_SESSION_ID` as `claude_session` (set
only if empty). Thread ids accept `T-003`, `T-3` or `3`. `--body TEXT` or
`--body -` (stdin). Env: `VR_PORT` (default 4800), `VR_STATE_DIR` (default
`~/.local/state/vr`: `serve.pid` JSON `{pid, port, host, started}`, `serve.log`;
a relative value is resolved against the cwd, and `open` passes `VR_STATE_DIR`,
`VR_ARCHIVE_DIR` and `VR_REPO` to the daemon, which runs from `~`, as absolute paths, plus
`VR_HOME`, the worktree it opens, which the page shows when its URL names none).
The printed URL's host is always `localhost`; an environment where the
browser reaches the server by another name maps it itself.

| Verb | Behaviour (`--json` output) |
|---|---|
| `artifact [KIND [NAME]] [--commit REF]` | With no arguments lists the starter kinds. KIND prints the example. Adding NAME renders stdin to a new ignored file in project/materials. Returns a URL if this repo is already served, otherwise the path. JSON includes wt, path, name, commit and optional url. |
| `context [--init]` | `{text}` from worktree-local `project/CONTEXT.md`, empty if absent. Init prepares local ignores for the file and `project/materials/`, then creates the file and materials directory if missing. |
| `open [WT] [--port N] [--host H] [--artifact NAME]` | Start `nohup python3 -m vr serve` in the background unless a live server is recorded; wait until the port accepts (exit 1 with the log tail if the child dies). Validates an optional artifact filename before startup. Prints `http://localhost:<port>/?wt=<toplevel>[&base=REF][#artifact=NAME]` (`{url, pid, port, started, wt, log, baseRef, baseFound}`); when the base is not found it warns on stderr that the diff starts at the root commit and to pick one with `--base`. A running server's port wins over `--port`. |
| `serve [--port N] [--host 0.0.0.0]` | Foreground: lazily imports `vr.server`, works out the repo (`$VR_REPO`, else the main worktree of `--wt` or cwd's worktree), writes the pidfile with its own pid, calls `server.serve(host=, port=, repo=)`, removes the pidfile on exit (SIGTERM -> SystemExit). Refuses if another live server is recorded. |
| `status` | Exit 0 and `{running: true, pid, port, host, started, url, log}`, or exit 1 `{running: false}`. |
| `stop` | SIGTERM (SIGKILL after 5 s), remove the pidfile (`{stopped, pid}`). |
| `list [--open] [--sent] [--mine] [--all-worktrees]` | `{wt, key, threads: [thread]}`; `--mine` = `waitingOn == --as`. Broken rows kept (and kept by `--open`). `--all-worktrees` adds `worktrees: [{wt, key, threads}]`, every worktree of the repo with matching threads (used by /v:review to find the worktree the UI sent threads from). |
| `show T [--now]` | Text: the thread file verbatim (a NUL becomes U+FFFD), then with `--now` a `## now (worktree\|merge-base) · anchor: <state>` block: `pin: <state> (<why>)`, path:range (`was a-b` if moved), suggested resolving commit when open and not current, and the resolved range +-10 lines numbered, range lines marked `>`. When the range is gone it says which: "file deleted", or "the commented lines are no longer in this file (the file still exists)" followed by the current code +-10 around the old range, unmarked. A binary file: "binary file, no code excerpt". JSON: thread dict plus `now: {state, path, side, lines, was, target, target_sha, binary, file_exists, code: {start, end, lines} \| null, suggested_commit, pin, pin_why}`. New side resolves against `snapshot()`, old side against the merge-base. |
| `comment --path P --lines N[-M] [--side new\|old] --body` | `anchor.capture` then `create`. P is repo-relative, absolute, or relative to cwd. Returns the thread. |
| `reply T --body` | `comment` op. |
| `resolve T [--kind manual\|code-change\|answered\|wontfix] [--commit SHA\|worktree] [--body]` | `resolve` op (kind default manual). |
| `reopen T [--body]` | `reopen` op. |
| `repin T [--lines N[-M]] [--path P] [--body]` | `pin.repin`; without `--lines`, where the code is now. |
| `sync [--dry-run]` | `pin.sync(store, --as)`: repins open orphans whose code is unchanged, lists the rest. Text (exit 0): `sync <key> @<head>: N open · N ok · N repinned · N outdated · N orphan · N lost` (zero counts left out; `failed`, `broken` too; `@unborn` with no HEAD; "no open threads" when none), then one line per thread that is not ok, in bucket order: `repinned T-003 a.py:10-12 → a.py:13-15` (`would repin` with `--dry-run`), `outdated T-004 b.py:40-44 <why> (commit 9e1f2aa\|uncommitted edit) [intent] title` (the location is where the lines are now, with " (was a-b)" after it when they shifted: `b.py:45-49 (was 40-44)`; a lost thread's too, when it has lines), `orphan   T-006 d.py:5 → 7-8? <why> [intent] title` (the `→` part only with `repinTo`), `lost     T-007 c.py:10 <why> [intent] title`, `failed   T-008 <error>`, `broken   T-009 <error>`. `--json`: the report on one compact line. Held (`pin.why_held`): exit 1, stderr `vr: Nothing synced: <why>`, and with `--json` `{"error", "held": true}` on stdout. |
| `discard T [--body]` | `resolve` with kind `discarded`; like `resolve --kind discarded`, refused (exit 1) on a pinned thread (`pin.why_not_discard`, checked under the store lock). |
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
Errors are JSON `{error}` with 400 (bad input,
StoreError, ValueError), 404, 405, 409 (a refusal, `store.StateError`, body `{error, ...data}`), 410 (deleted worktree), 413 (a body over
`MAX_BODY`, 1 MiB: "request too large (limit 1 MB)" with `limit`) or 500 (GitError).

| Function / class | Description |
|---|---|
| `serve(host="0.0.0.0", port=None, *, repo=None, ui_dir=None, poll=2.0)` | Serve forever. `port` defaults to `$VR_PORT` or 4800. |
| `make_server(host, port, *, repo=None, ui_dir=None, poll=2.0, hub=None, home=None) -> Server` | Bound server, not yet serving (port 0 = ephemeral). `srv.app.hub` is the Hub; `srv.app.repo`, `srv.app.ui_dir`, `srv.app.home` (`home` or `$VR_HOME`, realpath; `app.home_wt(wts)` is it when listed and on disk). |
| `Hub()` | Event fan-out to the SSE streams. |
| `Hub.publish(ev: dict)` | Send to SSE streams. With `wt`, only that worktree's streams get it; without, all. |
| `Hub.subscribe() -> queue.Queue` / `unsubscribe(q)` | Raw subscription (each SSE stream uses one). |
| `why_not(wt, th, action, held=None, p=None) -> str`, `ACTIONS` | The one permission rule per thread action (below); `ACTIONS = ("reply", "resolve", "discard", "send", "repin")`; `held` (`pin.why_held`) and `p` (pin state) are computed when needed and not given. |
| `build_diff(wt, base, target, path=None)`, `diff_range(app, wt, mode, frm, to, mb)`, `commit_range(wt, frm, to, mb)`, `commits_view(wt, frm, to, mb) -> (from, to, base, target)`, `diff_payload(app, wt, qs, review=True)`, `write_viewed(app, wt, body)`, `threads_payload(wt, target, base)`, `thread_view(wt, th, target, base, target_type=None, live=None, held=None)`, `capture_for(wt, path, lines, side, rev, base)` | Route internals, importable for the CLI and tests. `diff_payload` is `/api/diff`'s payload for a query dict; `write_viewed` is `POST /api/viewed`'s work (validate, append, publish) returning `{n0, rev, n}`. |
| `Watch(wt)` | stat() signatures for the event stream: `git_sig()`, `threads_sig()`, `refs_sig()` (every directory under `<common>/refs/heads`, `refs/tags`, `refs/remotes`, those three and `refs/` itself, plus `packed-refs`; the list is rescanned only when one of their mtimes changes), `viewed_rev()` (`viewed.rev_at(common)`). |

Repo: `repo` arg, else `$VR_REPO`, else the main worktree of the cwd's repo (`ValueError` outside one). `wt` (query param, or
`wt` in a POST body) must be one of `git -C <repo> worktree list` paths
(realpath compare), else 400; omitted = home (`app.home_wt`), else the first (main) worktree. A listed
worktree whose directory is gone (prunable) is **410** "This worktree no
longer exists: <path>" on every route that takes `wt`; the UI then reloads
`/api/worktrees` (which reports it `exists: false`) and offers another.
**Base.** Every `/api/*` request may carry `baseRef=REF` in its query
string (a POST too): the request runs inside `gitx.using_base(REF)`, so
each merge-base it computes (diff, graph, log, pins, viewed, thread
capture) is against REF, and every `baseRef` it reports is REF. Without it,
the default (`$VR_BASE`, else the remote's default branch). A REF
`valid_base` refuses is a 400 "bad base '…'"; an unknown one diffs from
the root commit with `baseFound: false`. The page's views pass it (`api.js`
common params), so two tabs can review one worktree against two bases.
(`base` in `/api/threads` and in `POST /api/threads` is something else: the
old side's rev.)

VR locally excludes `/project/reviews/` when creating the threads directory unless Git already ignores it.

### Routes

| Route | Payload / response |
|---|---|
| `GET /api/artifacts?wt=` | `{items}` in reading order. An ignored regular project/materials/.order file lists filenames, one per line, first occurrence wins. Unlisted items follow by descending mtime. Items have name, kind (md or html), title, modified (epoch milliseconds), revision (mtime in nanoseconds as a string) and optional commit. A recognized opening `<!-- deck-kind: KIND -->` after the optional commit supplies category and label. Optional `links` lists deduplicated outgoing filenames that also appear in this listing. Only ignored local top-level .md and .html files in project/materials up to 4 MiB. |
| `GET /api/artifacts?wt=&name=` | Item plus `text` in JSON. The derived `links` field is exclusive to the listing. Excludes optional leading commit and kind comments. Invalid names return 400, unavailable files 404. |
| `GET /api/context?wt=` | `{wt, text}` reads the selected worktree's context file without initialization. |
| `GET /api/worktrees` | `{repo, home, baseRef, worktrees: [{path, name, branch, head, detached, key, exists}]}`; `home` is the worktree `vr open` started the server for, or null (unset, gone) |
| `GET /api/refs?wt=` | `{wt, default, baseRef, refs}`: `default` the base without `baseRef`, `refs` = `gitx.branch_refs` (the page's base suggestions) |
| `GET /api/log?wt=` | Legacy (scripts, tests; the page uses `/api/graph`): `{wt, baseRef, baseFound, base (merge-base sha), head, commits: [{sha, short, subject, author, date}]}` newest first; `baseFound` false when the merge-base fell back to the root commit |
| `GET /api/graph?wt=&uncommitted=` | `viewed.graph_payload`: `{wt, baseRef, baseFound, base (merge-base), head, branch (current or paused, else null), rev (viewed history), truncated, hidden, baseRefs: [{name, kind}] (refs on the merge-base), worktree: null \| {units: [unit]}, worktreeChecked (false with `uncommitted=0`: no snapshot was taken and `worktree` is null; the page keeps its last one), nodes: [{sha, short, parents: [sha], subject, body, note, author, date, aid, merge, refs: [{name, kind}], units: [unit] \| null}]}` (`body`: the message after the subject line, trailing blank lines dropped, '' when none). Nodes are `gitx.graph(wt, merge-base)` (newest first, topo order, at most 1000). `refs` kinds: `head` (`{name: "HEAD"}`, first, on HEAD's node), `current` (the checked-out branch), `branch`, `tag`, `remote`. `units: null` is a merge vr can't split (octopus, git < 2.36); `[]` an empty commit or a clean merge. `worktree` is non-null when the snapshot tree differs from HEAD's tree (or, with no HEAD, from the empty tree); its units are `gitx.patch_ids(HEAD, snapshot)`. `unit = {path, oldPath, status, pid, seen, n, rb, via, adopt}` (review fields as for pieces, below; the worktree's units take `rb` from `rb_worktree` and never `adopt`) |
| `GET /api/diff?wt=&mode=&from=&to=&path=` | `{wt, mode, baseRef, baseFound, repoState, viewedRev, base, target, patch, files: [{path, oldPath, status, additions, deletions, binary, large, hash, newLines, pid, review}]}` (`repoState` = `gitx.repo_state`; in the worktree view, and in commits mode with `to=worktree`, a path in its `unmerged` gets status `unmerged`, `_mark_unmerged`), plus `from`, `to` (the selection as full shas or the literal `"worktree"`, oldest first) in commits mode (see below). With `path=`, files carry no `pid` or `review` |
| `GET /api/viewed?wt=&mode=&from=&to=` | `{wt, mode, from, to, rev, files: [{path, pid, review}]}`: `/api/diff`'s review facts without the patch (same machinery, same errors) |
| `POST /api/viewed` | Body `{wt, mark: bool, client, keys: [{path, pid, unit?}], view: {mode, from?, to?}, implied?: bool}` -> `{n0, rev, n}` (`n` events written, numbered `n0 …`). 400s: `keys must be a non-empty list`; `too many keys (max 5000)`; `bad path` (not a string, empty, NUL, over 4096 chars); `bad pid '…'` (not `PID_RE`); `bad unit '…'` (not `worktree` or a full sha); `bad view mode '…'`; `bad view end '…'` (from/to not a full sha or `worktree`); `bad client` (not `^[A-Za-z0-9_-]{1,64}$`); `mark must be true or false`; `unknown commit 'abc1234' (unit)` (a unit naming no commit, one `cat-file --batch-check`). Keys are deduplicated by (path, pid), the entry with a `unit` winning. The server builds `ctx` (`viewed.py` line format); only `view.mode/from/to` and `implied` come from the body. Then publishes `{type: "changed", what: "viewed", rev, from: n0, client, keys: [[path, pid, "mark"\|"unmark"]] \| null (over 500 keys)}` (no `wt`: the history is repo-wide) |
| `GET /api/file?wt=&rev=&path=` | `{wt, rev (resolved sha), path, text}`; `rev` = commit/tree sha or `worktree` (default); 404 if absent |
| `GET /api/threads?wt=&target=&base=` | `{wt, key, target, base, threads: [thread + anchor + pin + can], others}` (see below; `others` = `Store.other_reviews()`, the branch's empty list names where the threads went); `pin` = `pin.info` against the live code: `{pin: pinned\|outdated\|orphan\|lost, path, lines, anchorState, repinTo, why, fileExists}`; `can` (below) |
| `POST /api/threads` | body `{path, lines: [s, e] \| n, side?: new\|old, body, rev?, base?}` -> 201 thread + anchor. Written as `user`. |
| `POST /api/threads/<T-NNN>/reply` | `{body}` -> thread (op comment) |
| `POST /api/threads/<T-NNN>/resolve` | `{kind?: manual\|code-change\|answered\|wontfix\|discarded, commit?: sha\|"worktree", body?}` -> thread; refused (`can.resolve`) when already resolved; kind `discarded` is the discard action (`can.discard`) |
| `POST /api/threads/<T-NNN>/reopen` | `{body?}` -> thread; 409 "T-NNN is already open" |
| `POST /api/threads/<T-NNN>/sent` | `{body?}` -> thread (event `sent`); refused per `can.send` |
| `POST /api/threads/send-open` | `{}` -> `{sent: [ids]}`: `sent` event on every thread `can.send` allows, checked and written under one lock (a repeated request sends nothing twice) |
| `POST /api/threads/clear-lost` | `{body?}` -> `{cleared: [ids]}`: resolves as `discarded` every open thread whose pin is `lost` and that `can.discard` allows, checked and written under one lock with one live snapshot (a repeated request clears nothing twice); 409 "Nothing cleared: " + `pin.why_held` mid-rebase or mid-merge. `body` goes on each resolve comment. |
| `POST /api/threads/<T-NNN>/repin` | `{lines?: [s, e], path?, body?}` -> thread (op repin, as `user`). Without lines: where its code is now. Refused per `can.repin` (pins held), and 409 when there is nowhere to put it (code not found without lines, a range past the end) |
| `POST /api/threads/<T-NNN>/discard` | `{body?}` -> thread (resolve, kind `discarded`); refused per `can.discard` |
| `POST /api/threads/repin-auto` | `{}` -> `{repinned: [ids], failed: [{id, error}]}` (`pin.auto_repin` = `pin.sync(near=True)`, as `user`): every open orphan with `repinTo`; publishes `changed/threads` when any; 409 "Nothing repinned: " + `pin.why_held` mid-rebase, mid-merge or mid-bisect (the page's **Repin N**) |
| `GET /api/events?wt=` | SSE (below) |
| `GET /`, `/<file>` | Static files from `vr-ui/` (next to the package; `ui_dir` overrides). `/` -> `index.html`. Traversal outside the dir -> 404. `.js` is `text/javascript`. Non-GET -> 405. |

Error bodies are `{error}` plus any `ApiError.data` / `StateError.data`
(no route sets any now). The removed routes (`/api/threads/<T>/ask`,
`/api/jobs`, `/api/jobs/<id>/stop`) are 404.

**Thread actions** (`can`, `why_not`). Every non-broken thread in
`/api/threads` and in a write route's reply carries `can: {reply, resolve,
discard, send, repin}`, each `null` when the
action applies now or a sentence saying why not (ready for a tooltip or
toast). The route for each action refuses exactly when its key is non-null,
with that sentence as a 409 `error`;
the check and the write happen under one store lock. A broken row has every
key set to "T-NNN is broken" (its routes answer 400, as `store.apply` says,
except `sent`: 409). The rules, first match wins:
- `send`: `store.why_not_send` (broken, resolved, already sent, your turn).
- `resolve`, `discard`: "T-NNN is already resolved" on a resolved thread.
- `discard`: `pin.why_not_discard` (pins held, or the thread still pinned).
- `repin`: "T-NNN not repinned: " + `pin.why_held`; a resolved thread may be
  repinned. Whether there is code to pin to without picked lines is not in
  `can` (the route answers 409 then; `pin.repinTo`/`pin.lines` tell).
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
  commit). Either end may be `worktree`, which is always the newer end
  (`from=worktree&to=X` is swapped): `X..worktree` diffs `X`'s first
  parent .. the snapshot tree; `worktree..worktree` diffs HEAD (the empty
  tree with no commits) .. the snapshot (the uncommitted change alone).
  Two commits where neither is an ancestor of the other are refused: 400
  `commits 1a2b3c4 and 5d6e7f8 are not on one line of history (neither
  contains the other)`; with `to=worktree` any branch commit is related. `to` defaults to `from` (or HEAD); `from` defaults to `to`, so
  `to=<sha>` alone is one commit. Given newest first (`to` an ancestor of
  `from`), the two are swapped. Both must be commits of the branch,
  merge-base..HEAD (`gitx.on_branch`), else 400: an unknown rev names its
  parameter (`unknown commit 'deadbeef' (to)`), a known one off the
  branch (main, the merge-base, an amended-away commit, a tree) reads
  `commit 80271eb (main) is not on feature/rate-limits` (the rev in
  brackets when it was not a sha); a bare `mode=commits` on a branch with
  no commits of its own is `no commits on <branch> since <base>`.
  `commit_range(wt, frm, to) -> (from, to)` holds these rules and
  `commits_view` adds base and target; `/api/diff` returns its result as
  `from`/`to` (the literal `"worktree"`, never the snapshot sha), so a
  short sha or a bare `mode=commits` comes back resolved.
- Any other mode (an old `since` included) is 400 `bad mode`.

`patch` is `git diff` with gitx's pinned settings (`PID_CFG`, `PID_DIFF`:
myers, `-M -U3`, a/ b/ prefixes, no textconv, no user `diff.relative`,
`orderFile` or submodule format) concatenated per file, ready for
`parsePatchFiles`; git's abbreviated `index` lines and the worktree's
attributes are kept, and undecodable bytes are shown as U+FFFD. Lockfiles
are left out by literal path (`_lock_excludes`: an entry whose new path
is one, and its old path unless another entry has it), so a file renamed
away from a lockfile name shows as a rename. Chunks pair with `files` by path (`gitx.pair_chunks`);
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
`hash` is the sha1 of the file's patch chunk: the display and reuse
identity (the page reuses an unchanged file's DOM), not the viewed key.
It is taken before the size check so a patch over 400 KB has one too; a
lockfile left out of the patch gets the sha1 of its raw entry (both blob
shas).

`pid` is the file's own key in the viewed history: its unit id over this
view's base..target (`gitx` "Change identity"), read off the displayed
chunk (raw bytes; one `patch-id` call for the view), or, when the shown
patch could differ from the id patch (a header-only chunk that is not a
lockfile's, which hashes the abbreviated `index` line; or a `diff`
attribute on a changed path, one `check-attr`), from `gitx.patch_ids`. `review` (`viewed.review_files`)
carries the facts the page derives the file's viewed state from:

```
review = {pid, unit: sha | "worktree" | null,     # set in single-unit views
          seen, n,                                # own key: on, its last event's n (0: never)
          rb,                                     # only when pieces is null: in worktree and head,
                                                  # a whole-view key of this mode and branch was
                                                  # marked at another pid; in commits mode, an unseen
                                                  # covers unit has rb
          pieces: null | [piece],
          covers: null | [piece]}                 # pieces null only: the branch's units in the file's
                                                  # change; a mark writes them, the state ignores them
piece = {unit: sha | "worktree", path, pid, seen, n,
         rb,                                      # read before at another version (rb_unit / rb_worktree)
         via: null | {path, pid, n},              # an on key that makes it read by alias
         adopt}                                   # on, but not yet marked as this commit's: the page
                                                  # re-marks it with its unit (implied)
```

`pieces` is null with no HEAD, over the 2000-commit cap,
when the view's commits leave merge-base..HEAD (a "merge develop in"
commit, a range across one), when a commit's units are unknown, and for
a file no unit matched. `seen` and `via` are separate: a piece is read
when `seen` or `via`. `viewedRev` is the history's rev the review was
computed at.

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
on the PR's code only. Tree revs (worktree snapshots) pass.

**SSE** `GET /api/events?wt=`: `text/event-stream`, one JSON object per
`data:` line. First `{type:"hello", wt, viewedRev}` (`viewedRev`: the viewed
history's rev). Every `poll` seconds (2 s)
stat() of `<gitdir>/HEAD`, `<gitdir>/index`, `<common>/packed-refs`, the
branch ref, and the threads dir plus each thread file (no git status):
`{type:"changed", what:"git", wt}` / `{type:"changed", what:"threads", wt}`;
`Watch.refs_sig` (ref directories, so tags, other branches and fetched
remotes; a commit changes it too): `{type:"changed", what:"refs", wt}`.
Viewed: each stream keeps the rev it has sent (from `hello`), and sends
every rev once, in order. A hub `changed/viewed` event (from `POST
/api/viewed`: `{rev, from, client, keys}`) goes out as it is when its
`rev` is newer and its `from` follows on (`from <= sent + 1`); when it
skips revs (another process's write the poll has not seen, two POSTs
published out of order) the stream sends a replay instead, as does the
poll's own check of `viewed.rev_at` (other processes' writes):
`{type:"changed", what:"viewed", rev: the log's rev, from: last sent +
1, keys: [[path, pid, op]] | null}` (keys from `Fold.since`; null past
500 or past the tail; no `client`, so every page applies it). A late
hub event at or below the sent rev is dropped (the replay had it).
Plus every hub event for this worktree (or without `wt`); another
worktree's are not forwarded. There are no job events. `{type:"ping"}` after `HEARTBEAT` (15 s) idle: an event, not an SSE comment, so the page's watchdog (`live.js`) hears a quiet server.

## vr-ui/ (browser UI)

Vanilla ES modules, no build. `index.html` loads `app.js` as a module at the
end of `<body>`; no module touches the DOM at import time. Leaf helpers
(`dom.js`, `fmt.js`, `md.js`, `model.js`, `api.js`, `toast.js`, `menu.js`,
`chips.js`) and `state.js` never import feature modules. `graphlayout.js`,
`review.js`, `viewfilter.js`, `commitnav.js` and `undo.js` import nothing and touch no DOM: node tests import them
(`node --test vr-ui/tests/`, run by `vr/tests/test_ui.py`). Feature modules may
import each other (the cycles are safe: no import is used at top level).
`keys/` imports the features; outside it only `app.js` and `tooltip.js`
(the key registry `keys/dispatch.js` and `keys/state.WIN_NAME`) import
from `keys/`, and nothing imports `app.js`. Cross-module refreshes go through the `state.js`
bus (`on`/`emit`).

- `artifacts.js` and `artifacts.css` provide the context popover and
  Deck reader. The URL fragment `#artifact=NAME` opens a modal over the
  current review. Following a document link pushes a history entry.
  Moving along the reading sequence replaces the current entry.
  Inbox marks are local to the browser and worktree, keyed by filename
  and revision. The reader refreshes the list without replacing open content.
  HTML uses sandboxed srcdoc with only allow-scripts. A private message
  channel forwards reader shortcuts, diagram navigation keys and clicks on
  declared sibling references. The reader accepts only local destinations
  indexed for this document. Markdown uses `renderMarkdown(text, {tables:
  true, localLink})`. Comment and context rendering keep their original
  URL policy.
- `app.js`: entry point. `wire()` (DOM listeners), `main()` (drops the
  legacy `vr:viewed-at:*` keys: `state.dropLegacyViewedAt`), `window.vr`.
  The focus refresh reloads the diff only for `state.liveView()`.
- `app.js` also imports `commitbar.js` for its bus subscriptions.
- `tooltip.js`: the controls' tooltips, from the key registry
  (`keys/dispatch.ACTIONS`). A control with a key equivalent names it:
  `data-action="commit.older"` (several ids, space-separated, give a row
  each; every id must be a `bindings.js` id); its tooltip is the action's
  `tip` and its keys (at most three) as `<kbd>` chips (`pretty`), a window
  note when the binding works in one window only ('(files)') or in visual
  mode, then the element's own line, `data-tip` (the commit it goes to,
  why it is disabled; `\n` breaks lines). An element with only `data-tip`
  gets the same tooltip with that line alone. `setTip(el, text)` writes
  `data-tip` ('' drops it; a shown tooltip follows), `tipText(el)` reads
  it (the toast of a disabled control: `keys/lists.compare`,
  `card.repinToPick`). `initTooltips()` (from `app.wire`, after
  `initKeys`): one `#vr-tip` (`role=tooltip`, `pointer-events: none`),
  shown 300ms after a mouse rests on a control (at once when moving on
  from a shown one within 400ms; never for touch or pen), at once when
  keyboard focus lands on one (`:focus-visible`, never a text box); hidden
  on Esc (not taken: Esc still acts), a scroll anywhere, a pointerdown
  (until the pointer leaves that control), the pointer or focus leaving,
  window blur or resize, or the control leaving the page or losing its
  text (a 250ms poll while shown, which also follows a changed `data-tip`).
  Placed below the control, centred, above it when it would run under the
  status line or off the bottom, beside a wide row (≥200px: the commit
  graph) or a menu item (right, else left) so walking a list never hides
  the next rows, always inside the viewport. While shown the control, and
  a focused control inside it (the Viewed checkbox in its label), gets
  `aria-describedby="vr-tip"` (removed on hide, other ids kept); a label
  that only repeats the control's accessible name and the `<kbd>` glyphs
  are `aria-hidden`, the keys read out by `dispatch.spoken` in a
  `.sr-only` span. Controls with `data-action` carry no `title`.
  `vr-ui/tests/tooltips.test.mjs` fails on an unknown action, a
  `data-action` element with a `title`, or a tooltip text (title,
  `data-tip`, `setTip`, `bindAction`, `viewfilter.TITLE`) that spells a
  key ('(J)', '(Space r)', '(zM …)').
- `viewfilter.js` (pure): the inbox and the view filter's rules (DESIGN
  §3.3, The inbox). `FILTERS` (`inbox`, `all`), `LABEL` / `TITLE`
  (button text and tooltip), `validFilter(v)` (anything else, an older
  vr's four filters included, is `inbox`), `otherFilter(v)` (`zv`),
  `inInbox(state, open = 0)` (state: `review.fileState`'s `none | unread
  | partly | changed | viewed`; in: unread, partly, changed, or `open` >
  0), `inboxClear(files)` (files non-empty and none with `f.inbox`),
  `wantsHidden(filter, f, clear = false)` (Inbox, not clear, `!f.inbox`
  and not `f.revealed`), `hiddenNote(n)` ('N viewed hidden', '' for 0),
  `clearNote(n)` ('Inbox clear · N files viewed'), `fallbackIndex(keep,
  i)` (first kept at or after i, else last kept before, else -1),
  `foldWhy(close, {query, loaded, shut})` (why the tree's Collapse /
  Expand all can't act, '' when it can), `totalText(shown, total)`.
- `commitnav.js` (pure): moving between commits. `W` ('worktree'),
  `commitOrder(rows)` (the graph's rows newest first -> the review order,
  oldest first: the commit rows reversed, then `worktree`; no base /
  more), `position(order, from, to)` (`{lo, hi, n}` 1-based, either end
  order; null when an end is not in order, e.g. outside commits mode),
  `positionText(p)` ('3 / 7', '2–4 / 7', '' for null), `stepId(order,
  from, to, dir)` (dir -1: the one before the older end; 1: the one after
  the newer end; outside a commits view -1 is the newest node and 1 is
  null), `nextUnread(order, unread, from, to)` (the first id after the
  newer end for which `unread(id)`, wrapping to the start, never inside
  the view; outside a commits view the first such id; null when none),
  `landing(order, unread)` (the first such id, or null).
- `undo.js` (pure): the viewed undo stack and the toast's words. An
  entry `{v, keys, was: [bool] (each key's on-state before), paths?,
  label?}`. `createUndo(max = MAX (200))` -> `{push(e, {merge}) (e joins
  the top entry's group when merge and the same v, else a new group;
  sets e.group; the oldest drops past max), pop(), top(), group(g) (its
  entries on the stack, oldest first), popGroup(g) (the top run of g,
  newest first), size, clear()}`; `revertKeys(e)` (the keys whose `was`
  differs from `e.v`: what an undo writes back to `!e.v`),
  `groupText(entries)` ('Viewed foo.go', 'Viewed 3 files' (paths
  deduped), 'Marked foo.go not viewed', 'Marked 1a2b3c4 read', 'Marked 2
  commits read'), `undoneText(entries)` ('Undid: ' + groupText).
- `graphlayout.js` (pure): `layout(rows)` for rows newest first
  (`{id, parents}`: the `worktree` row, the commits in topo order, then
  `base` or, when the graph was cut, `more`; a parent not among the rows
  is drawn as a stub) -> `{width, rows: [{id, col, segs: [{x1, y1, x2,
  y2, stub?}]}]}`: x in lanes, y in [0, 1] within the row (0 top, .5 the
  node, 1 bottom), so every segment lies in its own row. A node takes the
  leftmost lane expecting it (other lanes expecting it converge on it),
  else the first free one; its first parent keeps the lane (two tips of
  one parent keep theirs until the parent's row), other parents take the
  first free lane right of it or join the lane already expecting them;
  lanes never shift and are reused once free; deterministic.
  `ancestors(byId, id)` (reflexive), `isAncestor(byId, a, b)` (a is b or
  reaches it), `orderPair(byId, a, b)` (`{from, to}` older..newer, null
  when neither contains the other; `worktree` is newer than every commit),
  `rangeIds(byId, from, to)` (what `to` reaches and from's first parent
  does not: the rows a commits view diffs, as the server's
  `rev_list(to, ^parent1(from))`; empty when `from` is not a row).
- `review.js` (pure): the page's viewed derivation (DESIGN §2, Viewed).
  `seenKey(path, pid)`; the seen map is `seenKey -> {on, n}` (a key's
  last event; a key the map lacks falls back to the payload's `seen`/`n`).
  `pieceSeen(seen, p)` (own key on, or `p.via` on). `keysOf(review, path,
  {unmark})` (own key with `review.unit`, every piece and every `covers`
  unit with its unit; on unmark also their `via` keys); `adoptKeys(units,
  seen, uid = null)` (`{path, pid, unit}` of the `adopt` units still on in
  `seen`, unit `uid` or the piece's own; never the worktree's) and `keysOfUnits(units, uid,
  {unmark})`, both through `dedupe` (one entry per key in first-seen
  order, a unit-bearing entry replacing a unit-less one in place, as the
  server dedupes, so the i-th key sent is written at `n0 + i`).
  `fileState(review, path, seen)` -> `{state: viewed|changed|partly|unread|none,
  k, n, ownWins, uncovered}`: without pieces n = 1 and the own key decides
  (changed = `review.rb`); with pieces viewed = every piece seen or
  `ownWins` (own key on with an n above every unseen piece's), changed =
  not viewed and some unseen piece has `rb`, partly = some seen;
  `uncovered` = the unseen pieces of a file viewed by `ownWins`.
  `nodeState(units, seen)` -> `{state: read|changed|partly|unread|empty|unknown, k, n}`
  (`units` null: unknown; []: empty); `nodeDone(st)` (read, empty or
  unknown). `reviewEntries(review, path)` / `unitEntries(units)` (seen-map
  entries, covers included; via keys are on, at `via.n`), `ingest(seen,
  entries, pending, held = null)` (an entry replaces the held one when its
  n is at least as large; a key in `pending` is skipped, its latest entry
  kept in `held`), `applyEvent(seen, ev, pending, held = null)` (a
  `changed/viewed` event's i-th key at `ev.from + i`), `settled(own,
  held)` (what a settled toggle leaves: `held` when its n is larger), `chunkKeys(keys,
  maxKeys = 2000, maxBytes = 512 KB)` (one write as POST bodies under
  `server.MAX_BODY`).
- `marks.js`: `writeKeys(keys, mark, view = currentView(), {implied})`:
  sets every key in `S.seen` at once (`{on: mark, n: 1e15 + S.opSeq}`,
  above any server n) and in `S.pendingSeen` (a token per write), returns
  the keys' previous values (`Map seenKey -> {on, n} | null`), and appends
  the POSTs (`chunkKeys`) to one promise chain, so the server records
  toggles in click order. On success each key still pending under this
  write's token takes its real `n0 + i` (`rev` for every key if the
  server's count differs), or the entry held for it meanwhile
  (`S.heldSeen`, another tab's later write), and `S.viewedRev` rises to
  `rev` when `n0` follows on from it (`state.advanceViewed`; a gap leaves
  it); on failure the keys still held by this write go back to the held
  entry or their previous value, 'seen-reverted' is emitted and "Could
  not save viewed: …" toasted. A view reset since (`S.viewEpoch`) does not
  stop queued POSTs (the body names its worktree; the history is the
  repo's): their answers are ingested into the new seen map instead of
  settling, and 'seen-reverted' re-derives; a failure there only toasts.
  `currentView()`: `{mode}` or, in commits mode, `{mode, from, to}` with
  the diff's full shas or `worktree`.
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
  `S.stickyThread`), `inFilter`, `KIND_LABEL`, pins,
  `whyNot(t, action)` (the one rule for a thread action: the server's
  sentence in `t.can`, '' when it applies, ending in a full stop),
  `whyPinsHeld(S)` (from
  `S.diff.repoState`: 'Rebase of feature/x in progress · router.go
  unmerged: pin states are provisional until …', why Repin N and Clear
  wait, as `pin.why_held`; `OP_TEXT` words each op, `bisect` included), `repinLines` (where p repins), `repinPick(S, t, sel)` /
  `whyNotPick` (lines picked in the diff: the draft's range or a visual
  selection, on t's side, in the Worktree view), `whyNoRepin` (p's toast,
  by pin state), `saidComments` (bodies that aren't repin notes: the
  count and the row's last line, legacy late replies included),
  `toRepin` (open orphans with `pin.repinTo`: Repin N's count) and
  `toClear` (open lost threads: Clear N lost's count), `fileOfThread` (null for
  a broken thread, a file not in the diff, or an `uncommitted` anchor:
  the view doesn't show those lines, so the thread is 'panel'),
  `threadCounts`).
- `chips.js`: `statusLetterEl(meta, fd)` (the A/M/D/R/T letter, tooltip
  `fmt.statusText`), `badge(text, tone, {outline, count, mono, title})` (the one
  status primitive: `.badge.tone-*`), `stateBadge` / `turnText` (turn or
  resolution; the status line uses the same text), `pinBadge`, `anchorBadge`
  (moved / changed / outdated / uncommitted), `elsewhereBadge(th)` ('not in
  this diff', the row's and the card's, its tooltip saying why),
  `authorLabel` (a coloured name, not a badge), `threadBadge(counts)` (the
  only thread-count UI: tree files and folders, diff folder and file
  headers), diff stats, `fileStat(meta, cls)` (a file's '+a −d', a
  'bin' chip for a binary file, null for a change with no lines in the
  file header), status letters.
- `menu.js`: `<details>` dropdowns, built once and updated in place
  (`setMenuDisabled(d, on)`: any `details.menu`; sets `aria-disabled` on its summary, and `initMenus` stops a
  disabled summary's click, which Enter and Space also send); `initMenus()` closes them on outside click and on
  Esc (caught in the capture phase, so the key layer doesn't also act on it);
  an opening menu that would run past the viewport's right edge moves left,
  and one that would run under the bottom bars (status line, threads
  footer) opens upward (`.up`) when it fits (`fitMenu`). A menu opened from the keyboard (its summary focused)
  moves focus to its `.on` or first item; a closing menu
  blurs focus left inside its list. `menuItems(list)`: the items keys
  reach (not disabled or hidden; in the sidebar commit graph `.glist`,
  its commit rows, never its base row), walked by `keys/dispatch`
  `menuKeys` in a `.menu-list` or `.glist` (j/k, arrows, Home/End;
  Shift-Enter is a shift-click; `x` and Esc in the commit graph are
  graph.js's own listener). Items are `[text, fn, tip?, key?, attrs?]`:
  `tip` is the item's `data-tip`, `attrs` go on its button (the Resolve
  menu's `data-action`s).
- `toast.js`: transient messages (bottom centre, in a `role=status`
  polite live region; errors are `role=alert`), with an optional inline
  action button; a `key` (a thread id, 'filter'; default the kind and
  message) names what a toast is about, and a new toast with the key of
  one on screen updates that one in place with a fresh timer, so repeats
  never stack; the timer pauses while the pointer or focus is on it
  (restarting in full); at most three show: past that the oldest plain
  (ok / info) toast goes first, the new one included, then the oldest
  error, an action (undo) toast last. `life` (ms) overrides how long it
  shows (default 8 s with an action, 6 s an error, else 4.5 s);
  `toastShown(key)`: a toast with that key is up and not fading.
  `toastError(what, e)` is the one wording for a failed
  action: `'<what>: <reason>'` ("Could not send to Claude: ...").
- `state.js`: `S` (the full state shape; `S.log` is the last `/api/graph`
  payload, or `{wt, nodes: [], error}`; viewed: `S.seen`, `S.viewedRev`,
  `S.pendingSeen`, `S.heldSeen`, `S.client` (this tab's id, 32 alphanumerics, sent as
  POST /api/viewed's `client`), `S.viewEpoch`, `S.opSeq`, `S.logStale`),
  `advanceViewed(from, rev)` (raise `S.viewedRev` to `rev` when events
  `from..rev` follow on from it; false on a gap), `store` (localStorage), `liveView()` (not commits mode, or commits
  ending at `worktree`: a view a git change or refocus reloads),
  `legacyViewed(path, hash)` / `dropLegacy(path, hash)` (an older vr's
  `vr:viewed:<path>:<hash>` mark), `dropLegacyViewedAt()` (every
  `vr:viewed-at:*`), `dropLegacyViewed()` (every `vr:viewed:*`; for the
  release after the migration, not called yet),
  `readUrl()` (validates the mode against `MODES`; returns a note when it
  dropped one; `S.landing` when the URL has no `mode`; `S.base` from
  `base=`, null when absent), `readPrefs()`
  (diff style and `S.viewFilter` from `vr:fileFilter`, validated by
  `viewfilter.validFilter`, default `inbox`; drops an older vr's
  `vr:viewFilter` and `vr:sort`; `S.inboxClear` is set by
  `files.applyViewFilter`; the thread filter is
  per worktree under `filterKey(wt)`, read back by `data.fetchThreads`
  with a worktree's first list), `isFolded(dir, which)` /
  `setFolded(dir, which, shut)` (`which`: 'diff' | 'tree'; the shut
  folders of `S.wt` under `vr:folds:<wt>` = `{diff: [dirs], tree:
  [dirs]}`, '' the root, the key deleted when both are empty),
  `migrateLegacyFolds(wt)` (an older vr's global `vr:fold:<dir|/>` keys
  become the first opened worktree's diff and tree folds, then are
  dropped; nothing when `vr:folds:<wt>` exists), `writeUrl({push})` (push: a picked view gets
  a history entry; else the entry is replaced; one commit is `to=` alone;
  `base=` when `S.base` is set),
  the bus, `effectiveStyle()` (unified at phone width or when
  the diff pane is under `SPLIT_MIN`, `S.centerNarrow`; else `S.diffStyle`;
  `isNarrow`, `NARROW`).
- `api.js`: fetch; every non-GET sends `X-VR: 1`. `setCommonParams(fn)`:
  params every request's query string carries, a request's own winning
  (data.js: `{baseRef: S.base}`). Failures are
  `ApiError(status, message, data)`: status 0 and "the vr server is not
  reachable" when no response came, or "the vr server is not answering (no
  reply in 20 s)" when none was complete within 20 s (the request is
  aborted); `data` is the error body's other
  fields; a non-JSON error body becomes its text
  when short and plain, else `HTTP <status> <text>`. `post` refuses a
  body over 1 MiB (= server.MAX_BODY) before sending, as the
  server would: `ApiError(413)` 'request too large (limit 1 MB)', the
  wording every caller shows. `setOnGone(fn)`: a 410 from any request
  calls fn(message) (data.js: `worktreeGone`). `get(path, params,
  {latest: key})` answers only while it is the newest request of that
  key and no `resetEpoch()` came since. A stale answer, and a 410 handed
  to onGone, reject with an ApiError marked `quiet`, which the loaders
  drop.
- `data.js`: `start()` (worktrees, then events, log, diff; a failed
  worktree list shows a Retry; `openView()`: with `S.landing` it loads the
  graph first, then `land()` picks the view (`graph.landingId()`: the
  oldest node with something to read, in commits mode; none, or no
  graph, the Worktree view) and the diff loads it, the URL then naming it
  (replaced); without, the graph and the diff load at once), `refresh()` (re-runs `start` when that never
  got through; restarts a dead event stream; shows the loading note at
  once; lists worktrees before the log and diff, and a failed list ends it
  with 'Could not refresh: …' (a toast over a diff, else the pane with a
  Retry); while `S.gone` only re-checks), loads worktrees (a `?wt=`
  written another way (`fmt.normPath`) or naming a directory inside a
  worktree opens that worktree and the URL is corrected silently; an
  unknown or deleted one falls back, landing (`S.landing`), with a toast; no
  `?wt=` opens the fallback silently, in the view the URL names. `fallbackWt()`: `S.home` (the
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
  removed or other, also for `recheckGone`), the graph (`loadLog({refsOnly})`:
  `/api/graph`, latest only; with `refsOnly` and a graph of this worktree
  held it asks `uncommitted=0` and keeps the held `worktree`, or loads
  again in full when HEAD moved; ingests every unit and via key into `S.seen`,
  raises `S.viewedRev`, clears `S.logStale`, then `files.adoptUnits()`; a failure shows in the graph
  section with a Retry; in commits mode a picked sha that left the graph is
  toasted, and a picked `worktree` that is clean now says so;
  `scheduleLog({refsOnly})` is the one debounced (250 ms) load every caller but the
  graph's Retry, `S.logStale` and landing goes through: start-up, Refresh, a
  worktree switch, a resync and the git and refs events (refs: `refsOnly`;
  the burst's load is refsOnly only when every ask was); it returns a
  promise settled when the load that serves it is done), viewed
  (`loadReview()`: `/api/viewed` for the view on screen, latest only,
  ingested; each file whose path and own `pid` match takes the new
  `review`; any other difference reloads the diff when `liveView()`; then
  `files.syncReview()`. `reviewSoon()` debounces it 250 ms),
  diff (`diffQuery`; `loadDiff({keepScroll, push})`: latest only, adopts the
  server's full `from`/`to` (or `worktree`), pushes history only once
  loaded; ingests every file's `review` and raises `S.viewedRev`; the same
  patch as on screen keeps the files with the new metas and runs
  `syncReview`; then `files.migrateLegacy()` and `files.markImplied()`; on a 4xx for
  a non-worktree view falls back to worktree with one toast, on a 4xx for
  the worktree view lets `refreshWorktrees` check the worktree, on other
  failures restores the view on screen and toasts, or with no diff shows
  the error with a Retry, sets `S.diffError` (the panel note; the tree
  renders nothing without `S.diff`) and still loads threads), threads (`loadThreads`
  is coalesced: awaiting it means `S.threads` reflects a fetch started
  after the call; it reads against the worktree when there is no diff; a
  fetch whose `S.diff` was replaced meanwhile is dropped, its error too;
  a fetch sets `S.otherReviews` from the payload's `others`;
  `S.threadsLoaded`/`S.threadsError` drive the panel's loading and error
  text), `applyUrl()` (popstate; a URL without `mode` lands; another
  worktree or base is a `switchWorktree`), `switchBase(ref)` (empty: the
  default; sets `S.base`, then `switchWorktree(S.wt)`: the view resets and
  lands, the URL gets a history entry),
  `resetView(why)` (first shelves unsent text with `why`, `unsent.js`;
  clears the viewed undo stack, `files.clearUndo`) and
  `switchWorktree(wt, {push, mode, from, to, why})` (mode null, the
  default, lands); `resetView` bumps the api epoch, so every load for the
  old view is dropped, and empties the seen map, pending and held keys,
  zeroes `S.viewedRev` and bumps `S.viewEpoch` (writes in flight are still
  sent; their answers feed the new seen map, `marks.js`). A 410 from any request is `worktreeGone(msg, {removed})`
  (api.js onGone): `resetView`, `S.gone = {name, what, removed, msg}`, `closeEvents`;
  `S.wt` is kept (controls.renderWorktrees adds a disabled "(no longer on
  disk)" or "(removed)" option), the pane shows the notice (`S.gone.what`,
  also the panel's and the commit graph's words) and an Open button for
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
- `actions.js`: thread actions (`cardCtx`, `threadAction(t, action,
  run)` (a key's way in: toasts `model.whyNot` or runs), `threadOp`,
  `resolveThread`
  (`{draft}`: only the card's Resolve menu sends the reply box text),
  `reopenThread` (all toast on success and on failure, nothing when the
  card ignored a repeat), and the
  bulk actions `SEND`, `REPIN`, `CLEAR`: descriptors `{name,
  why(), run()}` (why: '' or the reason it waits, `model.whyPinsHeld` for
  all but Send, which run() toasts instead); `bindAction(btn, d, tip)`
  sets a button's disabled state and tooltip line (`tooltip.setTip`) from
  why() and `busy(name)`;
  each runs one at a time, toasting successes and failures once each;
  Repin N is one `POST /api/threads/repin-auto` (busy key `repin`; toast
  "Repinned T-002, T-005", or "Nothing to repin." on an empty list with
  no failures, or the server's refusal; plus one error toast "Could not
  repin T-003: <reason>" per entry in `failed`); Clear N lost is one `POST /api/threads/clear-lost`
  and its toast offers Reopen for every
  thread it cleared; a resolve toast reads "T-029 resolved" for
  no reason, else "T-029 resolved: Fixed", with Reopen; a failed op
  toasts "Could not <verb> T-029: <reason>" (`OP_VERB`; a reason naming
  the thread reads "it ..."), and a resolve refused because the thread
  was resolved meanwhile (409) re-lists and names the resolution that
  stands ("it was already resolved (Won't fix · Claude)."); with nothing
  to do Space s and Space u toast one info sentence each
  (`NOTHING`: "Nothing to send.", "Nothing to repin."); bulk toasts name
  at most 4 ids (`fmt.idList`); `repinToPick(tid, pick)`).
- `live.js`: `/api/events` (`connectEvents`, `ensureEvents`, `closeEvents`;
  when the EventSource gives up (CLOSED) it runs `refreshWorktrees` and,
  if the worktree is still good, reconnects with backoff; refetches the
  graph (`scheduleLog`), worktrees
  and the diff (which reloads the threads; threads alone unless
  `liveView()`) when a lost stream reopens, and that stream's `hello`
  with a `viewedRev` above `S.viewedRev` counts as a key-less viewed event
  (a first connect's is ignored: start-up loads everything);
  `changed/viewed` (`onViewed`): this tab's own (`client` = `S.client`)
  only raises `S.viewedRev` when it follows on (`advanceViewed`), else it
  is a gap; keys that follow on (`from <= S.viewedRev +
  1`) are applied (`review.applyEvent`, pending keys held) and
  `files.syncReview()` re-derives, with no fetch; a gap or a key-less
  event sets `S.logStale` and runs `data.reviewSoon()` (the graph is never
  refetched for a viewed event: its rb and aliases wait for the next
  load); `changed/refs` runs `scheduleLog({refsOnly: true})`; `changed/git` (600 ms
  debounce) refreshes the worktrees, `scheduleLog()`s and reloads the
  diff when `liveView()`;
  a watchdog (`feed`, `HEARTBEAT_MS` 35 s, a little over two of the
  server's 15 s pings) closes a stream that has been silent that long, or
  never opened (a hung server), marks it lost and reopens it with the same
  backoff;
  `setLive(ok, {off})`: the dot, plus the header's `#conn` notice "vr
  server not reachable · retrying" once the stream has been down 2s,
  hidden when it reopens or is turned off (`closeEvents`); a git change
  also refreshes the worktree names); event types it doesn't know are
  ignored. A resync
  after a lost stream clears card errors that said the server was
  unreachable (`Card.clearConnectionError`).
- `controls.js`: left head: worktree (a gone `S.wt` as a disabled
  option), the whole-branch compare modes Worktree | HEAD (`setCompare`
  runs `start()` while no worktree list has loaded; while `S.gone` they
  are disabled, their tooltip's line saying why (`setTip`; the Space c keys press the
  button and toast a disabled one's reason: `keys/lists.compare`), the
  range label (`base → target`; in commits mode `graph.commitLabel()`),
  the **Base** box (`#base`, `<Space>cb` `pickBase()`: `S.base`, or empty
  with the default as placeholder; Enter or a picked suggestion applies
  it through `data.switchBase`, an emptied box returns to the default, Esc
  and a blur leave it unchanged; `/api/refs` fills `#base-refs` on focus;
  a ref starting with `-` or holding spaces is refused with a toast),
  style (`setStyle` stores the setting; `applyStyle` re-renders files to
  `effectiveStyle()` and marks the split button `.paused` when the
  effective style differs), `initViewControls()` / `renderViewControls()`
  (the Files header's `#vfilter` seg: one button per
  `viewfilter.FILTERS`, `aria-pressed` and `.on` on `S.viewFilter`,
  calling `files.setViewFilter`; re-rendered on 'view-filter'). It
  re-exports graph.js's `renderCommits`, `resetCommitAnchor`,
  `seedCommitAnchor`, `pickCommit`, `focusGraph`, `newerCommit`,
  `olderCommit`, `goNextUnread`, `goPrevUnread` and `landingId` (data.js
  and keys/ import them from here).
- `graph.js`: the commit graph (`#commits-list.glist.graph` in the
  sidebar's `#graph-box`, header `#graph-sum`: 'N unread' or 'All read'
  (`.done`), with a completion ring over the review order) from `S.log`. Rows: the
  uncommitted changes (`worktree`, when `/api/graph` has `worktree`), the
  commits, then the base (`S.baseRef`, or 'root: <base>
  not found' with `.warn`) or, when `truncated`, '<hidden> older commits
  not shown'. A commit row is `button.gnode[data-sha]` (`.on` and
  `aria-current="true"` in the selection, `.wt` for the worktree; the
  worktree row's parent is `base` when HEAD is the merge-base) holding an
  absolutely placed `svg.glane` (`viewBox 0 0 W 1`, `preserveAspectRatio
  none`, non-scaling strokes; a diagonal is a cubic with its control
  points at the row's vertical middle; stubs dashed), an HTML
  `.gdot.gs-<state>` (`.sel` when selected) at the lane's x, then
  `.subj` and `.gstate`. The tooltip carries the full subject, sha, refs,
  author, date and the state in words. The base and 'more' rows are divs (the
  keys skip them). Lanes: 12px each up to 12, squeezed beyond;
  `--glanes` on `.grows` pads every row past them. `renderCommits()`
  (an `{inPlace}` argument is ignored): the loading, gone, error (Retry)
  and empty ('No commits since <base>', with the worktree row when dirty)
  states; when the rows, parents and refs are unchanged (`sig`) it only
  updates each row's state, title and selection in place, else rebuilds
  keeping the list's `scrollTop`; then the header, the selected row (the
  first `.on`) scrolled into `#graph-box`'s own view (nothing else
  scrolls), and `emit('graph')` (the commit bar and the inbox note
  re-render). Selection: the rows `graphlayout.rangeIds(from, to)` in
  commits mode (the commits the diff holds). `pickCommit(id, range)`: a
  click picks one commit (or `worktree`) and makes it the anchor; a
  shift-click (Shift-Enter: the synthetic shift-click of
  `dispatch.menuKeys`) with an anchor picks `orderPair(anchor, id)`, or,
  when neither contains the other, toasts '<a> and <b> are on different
  lines of history; shift-click a commit above or below <a> on its line'
  (key `range`) and keeps the anchor, also in a truncated graph (`git log
  -n` keeps every shown commit's descendants, so `orderPair` is exact
  there). The anchor counts only in commits mode and while it is
  `S.from` or `S.to`; else it is `S.to` (else `S.from`) when that is a
  row, and outside commits mode there is none (a shift-click picks one
  commit). Every pick `loadDiff({push: true})`. On a focused row (a
  keydown listener on the list, which stops the key layer) `x` runs
  `files.markNode` and Esc blurs it and emits 'set-win' 'diff'.
  `focusGraph()` (`<Space>cc`) focuses the `.on` (else first) row.
  `seedCommitAnchor()` sets the anchor by that rule after a load;
  `resetCommitAnchor()` clears it (a worktree switch). `commitLabel()`:
  'uncommitted' (from = to = worktree), '1a2b3c4 → worktree', 'from →
  to', one short sha. `graphUnits(id)` (a row's units; null for an
  unknown merge; undefined when there is no such row), `graphNode(id)`
  (the `/api/graph` node, or null), `reviewOrder()`
  (`commitnav.commitOrder`), `nodeLabel(id)` ('1a2b3c4' or 'the
  uncommitted changes'), `selectedIds()` (the selection in review
  order), `readState(id)` (`review.nodeState`, or null). Moving, over the
  review order with 'unread' = `nodeState` not done (`commitnav`):
  `stepTarget(dir)`, `olderCommit()` / `newerCommit()` (`stepId`; toast
  'This is the oldest commit', 'This is the newest' or 'Pick a commit
  first (H, or Next unread)', key `step`), `nextUnreadId()` /
  `goNextUnread()` (`nextUnread`; none: 'All commits reviewed', or 'No
  other commit has anything to read' when the one shown is unread),
  `goPrevUnread()` (the same over the reversed order), `landingId()`
  (`landing`); each picks one node; with no graph they toast 'Commits are
  still loading.', the load error, the gone notice or 'No commits since
  <base>.'
- `commitbar.js`: the commit bar `#commitbar` (grid area `bar` over
  `#center`), re-rendered on 'graph'; hidden while `S.gone` or with no
  worktree. Nav row `#cb-nav`: ◀ (`olderCommit`, disabled without
  `stepTarget(-1)`), `.cb-pos` (`commitnav.positionText`, 'all N' outside
  commits mode), ▶ (`newerCommit`), `.cb-mini` (a one-line subject, shown
  only at phone width once the head left the screen: `#commitbar.head-out`
  from an IntersectionObserver with a 96px top margin), and Next unread ▸
  (`goNextUnread`, when `nextUnreadId()`; else '✓ all read'). Head
  `#cb-head`: one commit: `h2.cb-subj` (the full subject, wrapping), the
  short sha, author, `fmt.fmtTime(date)` and `.cb-state.gs-<state>`
  (read, 'k/n read', 'unread · N changes', 'changed since viewed'), then
  optional **Message** and **Why?** toggles for the body and Git note.
  Each `.cb-detail` starts closed and remembers its state per SHA on this
  page. The worktree node shows
  'Uncommitted changes'; a range 'N commits · a..b' over an `ol.cb-list`
  of sha, subject and state per commit; Worktree / HEAD 'Whole branch:
  <base> → the worktree | HEAD' and the commit count. `pageTitle()`:
  'Deck · <artifact, subject or N commits> · <worktree>' (set on every render;
  `data.setTitle` uses it). A ResizeObserver keeps `--h-cbnav` (the nav
  row's height at phone width, else 0) on `<html>`.
- `files.js`: the diff pane: folders, files, `FileDiff` rendering (a file
  whose render or Load diff failed is `f.broken`, rebuilt by the next
  refresh; a failed `loadDiffFiles` redraws the file under an `.fbanner`; a
  file with no body is `f.empty`, its header note in `f.emptyNote`), viewed,
  folds (`aria-expanded` on each toggle), a stable path order
  (`orderFiles`: by folder, then path, once per build; marks never
  reorder), `loadLarge(f)` (a large
  file's diff on request, one at a time; the key layer's fold keys use it
  too). `buildFiles` emits 'files-will-build' before it rebuilds and
  'files' after; with `keepScroll` it keeps the first file on screen at
  its offset (exactly when that file was kept, its header when rebuilt;
  the old scrollTop when it left), not the raw scrollTop. Viewed: `f.state`
  is `review.fileState(meta.review, path, S.seen)`, and `f.viewed`,
  `f.changedSinceViewed` ('Changed since viewed' badge) and `f.partly`
  ('Partly viewed' outlined badge, titled 'Viewed in k of the n changes
  to it here…'; the checkbox `indeterminate`) are read off it; `none`
  disables the checkbox ("vr could not identify this change, so it can't
  be marked"). `syncFile(f, {local})` re-derives (head re-rendered on a
  change; a file newly viewed folds; `local`: a toggle here, folded iff
  viewed); `syncReview()` re-derives every file, the folder heads, the
  filter and on a change the tree; the graph in place (also on
  'seen-reverted'). `setViewed(f, v, quiet)` is synchronous:
  `markFiles([f], v, {quiet, own: true})` writes the union of
  `review.keysOf` over the files (`marks.writeKeys`), re-derives them,
  updates the graph in place, unless quiet scrolls a marked header into
  view, and applies the filter at once (a marked file leaves the inbox
  now). `own` (`setViewed`, `folderViewed`): clears `f.revealed` and
  pushes `{v, keys, was, paths}` on the undo stack (`undo.createUndo`;
  merged into the top group while the 'viewed' toast of that group is up,
  `toast.toastShown`), toasting `undo.groupText` of the group with 'Undo
  (u)' (key `viewed`, 5 s; the button undoes the group: `popGroup`).
  `undoViewed()` (`u`) pops one entry ('Nothing to undo' when empty);
  an undo writes `revertKeys` back to `!e.v` per entry (newest first),
  `syncReview`s, unfolds a file whose mark it undid, toasts
  `undo.undoneText` and emits 'viewed-undone' with the first file it
  named that shows (keys/index.js puts the cursor there). `clearUndo()`
  (data.resetView). `folderViewed(d)` is one `markFiles` (mark the
  unviewed, or unmark all). `markNode(id)`: a graph row's units
  (`review.keysOfUnits`; via keys on unmark), marked unless the node is
  read, then unmarked, with view `{mode: 'commits', from: id, to: id}`,
  on the undo stack too (`label`: `graph.nodeLabel`); an unknown merge or
  one without units toasts. `markImplied()`: the
  `uncovered` pieces of files viewed by `ownWins`, plus the `adopt`
  pieces and covers (`review.adoptKeys`), one quiet write with
  `implied: true` (idempotent). `adoptUnits()`: the same for the graph's
  `adopt` commit units, after each graph load. `migrateLegacy()`: files with an old
  `vr:viewed:<path>:<hash>` mark lose it there and, unless viewed or
  `none`, are marked in one quiet write. A symlink side of a patch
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
  Folds: a folder `d` has `d.collapsed` (its diff group) and `d.treeShut`
  (its tree row), both from `state.isFolded` in `buildFolders` (after
  `state.migrateLegacyFolds`). `toggleFolder(d, c, {render = true})` is
  every single-folder fold and the diff's `zM`/`zR`: it sets and stores
  both (render: false leaves `renderTree` to the caller). `foldTree(close)`
  (the tree's Collapse / Expand all, `zM`/`zR` in the files window) sets
  and stores `d.treeShut` alone for folders with shown files, then
  `renderTree`; when `treeFoldWhy(close)` (`viewfilter.foldWhy`) says it
  can't, it toasts that (key `tree-fold`) and returns it. `revealFile(f)`
  opens both folds. `shownFiles(d)`: the files the view filter shows;
  folder headers count their threads (`updateFolderCounts`).
  View filter (DESIGN §3.3, The inbox): `f.inbox`
  (`viewfilter.inInbox` of its state and its open threads, shown and
  ghost), `f.filtered` (its section `hidden`), `f.revealed` (shown for a
  thread or a jump: `revealFile`); a folder group is `hidden` when every
  file is filtered (set when `buildFolders` makes it and re-checked on
  every `applyViewFilter` call, flips or not); `S.hiddenCount`,
  `S.inboxClear`. `applyViewFilter({anchor = true})` is the only place a
  section is hidden or shown: it recomputes `f.inbox`, sets
  `S.inboxClear` (`viewfilter.inboxClear`; turning clear folds every
  file once), hides each file `viewfilter.wantsHidden(S.viewFilter, f,
  clear)` says to unless a comment draft is on it (by path), at once;
  before the DOM changes `hooks.fallback(hides)` moves the key cursors,
  then `keepAnchor(stays, fn)` keeps `hooks.anchor(stays)` (or the first
  staying section reaching into the view) at its screen offset; renders
  the inbox note; emits 'filtered' and re-renders the tree when anything
  changed (returned). Callers: `markFiles`, `markNode` (via
  `syncReview`), `syncReview`, `revealFile`, `setViewFilter`, `buildFiles`
  (`anchor: false`, before `restoreScroll`) and `panel.setThreads` (after
  `placeThreads`: an open thread keeps a file in the inbox).
  `setFilterHooks({fallback, anchor})` (once, keys/index.js).
  `setViewFilter(v)` (clears `revealed`, stores `vr:fileFilter`, emits
  'view-filter'). `buildFiles` carries `revealed` by path while the view
  (`wt`, mode, from, to: `S.filterView`) is unchanged, clears it (and
  `S.inboxClear`) otherwise; `scrollAnchor` / `restoreScroll` skip
  filtered files. `renderViewNote()` (also on 'graph'): `#inbox-note`
  (`role=status`), shown while `S.inboxClear`: '✓', `clearNote(N)`, and
  Next unread commit ▸ (`graph.goNextUnread`, when `graph.nextUnreadId()`)
  or 'All commits reviewed'. A revealed file outside the inbox shows an
  'outside inbox' badge on its header (`renderRevealed`).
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
  A file row that is changed since viewed has `.is-changed` and a `•`
  (`.tmark`), one partly viewed `.is-partly` and a `◐` (`.tmark.partly`,
  titled 'Partly viewed (k of n changes)'). `foldFromTree(d,
  collapsed?)` is a folder row's fold (click, Enter, h, l), toggling from
  `d.treeShut` and folding both: false, folding
  nothing, while the filter is set. A row shows a file the text filter
  matches and the view filter lets through (`!f.filtered`); a folder row
  shows when any of its files does and reads shut from `d.treeShut`; a
  revealed file's row has `.is-revealed`. `#tree-total`:
  shown and total file counts with `viewfilter.totalText` in the tooltip.
  `#tree-note` (`role=status`, written only when its text changes):
  announces `hiddenNote` or displays `clearNote` while `S.inboxClear`. With
  nothing shown under the text filter: 'No files match “q”' plus '(N
  viewed, hidden by Inbox · Show all)'. Rows keep the path order. `#tree-fold` / `#tree-unfold`:
  `aria-disabled` and `data-why` from `files.treeFoldWhy`, refreshed on
  every render (app.js wires the clicks to `files.foldTree`, which toasts
  the reason). Rows are `tabindex=-1`;
  `keys/lists.paintTree` makes the cursor row the one Tab stop.
- `panel.js`: the threads panel and its card registry; the cursor row
  (else the first) is the list's one Tab stop, and focus on a row follows
  the cursor (a rebuilt row keeps focus); rows are reconciled
  by thread id (rebuilt only when what they show changed; a row's first
  badge is the turn or resolution, its second the pin state); the open thread is
  one `.thread.open` block: its row, then its card; `openThread`,
  `setFilter(k, {persist})` (stored under `filterKey(S.wt)`), the cursor
  by id (`S.cursorId`). The filter buttons and the unpinned box are
  updated in place / rebuilt only when their content key changes, since
  `renderPanel` runs between a mousedown and its mouseup (entering the
  threads window). `#panel-note` (above the unpinned box) carries the
  repo-state warning (`.pnote.warn`: `whyPinsHeld`,
  and for a merge that its files show as branch changes) or the
  diff-failed line; while `whyPinsHeld`, Repin N and Clear N lost are
  disabled with it as their tooltip. The unpinned box (`renderAttention`)
  carries **Repin N** (`model.toRepin`, `actions.REPIN`) and **Clear N
  lost**; the footer (`.pfoot`) holds only `#send-open` and hides with it. The empty list text,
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
  button row. `update(th)` rebuilds the excerpt, pin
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
  `act`, `resolve` and `sendReply` (through `act`) return true /
  false / null (ignored while another is in flight); `setBusy` sets the
  flag and the box's read-only state, and `updateBtns` is the one writer
  of the buttons' disabled state; a card's error clears when
  the thread's status changes; a reply in flight sets `.posting`
  ('Posting…', dimmed box) and the box empties once the comment shows in
  an `update`. The code label's badge is the pin
  word when the thread is not pinned (none for an open one: its pin box
  speaks; a resolved orphan reads its anchor state), else the anchor state. The
  Resolve menu hides on a resolved thread. Every button
  (Resolve, Reply, Send, the pin box's Resolve as fixed, Repin, Clear,
  and Repin to selection's aria-disabled) is
  disabled by its action's `model.whyNot` (the server's `th.can`), the
  reason as its tooltip's line (`setTip`); Send shows only where it
  applies. Each names its key binding (`data-action`: Reply `draft.send`,
  Send `thread.send`, Reopen `thread.reopen`, the pin box's
  `thread.resolveFixed`, `thread.repin`, `thread.repinSelection`,
  `thread.discard`, the Resolve items `thread.resolve*`, As written / Now
  `thread.writtenNow`). The pin box's
  Repin to selection sits just before Clear. The 'now' files are cached
  per target and path for every card until the next diff. Event chips
  (`EV`) keep labels for the legacy `ask-answer`, `ask-fix` and `late`
  events, and a legacy `run` id shows as a mono badge.
- `layout.js`: pane show/hide (`paneShown`, `initPanes`, `togglePane(w)`,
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
  thread-list rows), `MAPS`, `ACTIONS` / `action(id)` (the bindings
  with an `opt.id`, by id: `{id, sec, desc, tip, keys, modes, win,
  essential}`; one id over several bindings takes their keys together and
  the first's tip), `essentials()` (by `opt.essential`), `spoken(seq)`
  (a sequence in words for screen readers), `menuKeys` (inside a `.menu-list` or the
  commit graph's `.glist`); while the help
  shows every key goes to `hud.helpKey`), `cursor.js` (the diff rows,
  cached until a bus event changes them; a context row carries its old line
  as `oline` (`ranges.fileLineRows` / `sideLine`); the diff cursor, motions, folds (a large file's fold keys load it), viewed,
  visual (`selRange`: the anchor's side and block only; `diffMove` stops a
  selection at hidden lines with a toast; what is highlighted is what
  `c` and `y` take), comment, yank (a thread's old side keeps '(old)');
  `{` / `}` move by block (`run`); `expandAtCursor(all)` (`ze` / `zE`:
  `files.expandGaps` on the gaps next to the cursor's block, or all of a
  file's); `noRows()` / `diffTarget()` word an empty diff window for the
  status line and the verbs (`treeTarget`'s twin); `diffRows` skips filtered files and
  folders whose files are all filtered, `fileInView` too; `foldAll` (diff
  `zM`/`zR`) leaves filtered files alone; `filterFallback(hides)` (before
  files hide: the diff cursor to `fallbackIndex` over the old rows, then
  `lists.treeFallback`) and `filterAnchor(stays)` (the cursor row's
  element when on screen and staying); `viewedAtCursor` (`x`): in the
  diff, marking moves the cursor to the next unviewed file after it
  (else the next file; with none after, the file before when its own row
  hid), unmarking stays; in the files window the tree cursor goes to the
  next unviewed file row after the old place (rows the filter hid are
  gone);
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
  folder; `treeFallback(hides)`), `enter` (a large file's header loads it before the thread it
  stands for), `focusThreadRow`
  (a focused row is the list cursor), `compare(mode)` (`<Space>c{w,h}`
  press the mode's button, toasting a disabled one's reason (`tooltip.tipText`); `commits`
  is `graph.focusGraph`), `setWin` / `enterWin` (blurs a
  control focused in another window's zone, never a text box)), `hud.js` (which-key, the `?`
  help as a `role=dialog` with focus moved in and back and a close button:
  the essentials card (`dispatch.essentials()`, each its `tip` and up to two
  keys), then `details.kh-all` (All keys, folded; open state and search
  kept for the session) with a search (`.kh-search`: matches keys, their
  `<…>` names, descriptions and section; Esc clears it, then closes the
  help) over every binding by section; Tab cycles the box, close, summary
  and search (a `keydown` listener on the box, since dispatch leaves a
  text box's keys alone),
  `helpKey` (its hint text sits beside `HELP_SCROLL`; `/` opens All keys
  and focuses the search; Enter / Space on the summary fold it), `winNote`, the
  status line (the thread part reads whose turn it is, hinting only what
  applies) and its `? keys` button), `bindings.js` (every binding; a
  binding a control shares has `opt.id` (dotted: `commit.older`,
  `viewed.toggle`) and a short `opt.tip`; the essentials are `J`, `K`,
  `]u`, `]f`, `za`, `x`, `u`, `zv`, `c`, `r`, `n`, `?`; display-only
  bindings list the commit graph's keys (`graph.pick` Enter,
  `graph.range` Shift-Enter, `graph.read` x) and the text box's
  (`draft.send` Ctrl-Enter, Esc) for the help and the tooltips; a
  binding may be registered per window with its own description, e.g.
  `{n}G`; `zM`/`zR` are `foldTree` in the files window and `foldAll` in
  the diff and threads windows; `zv` toggles Inbox / All, toasting what
  it hides, key `view-filter`; `u` is `files.undoViewed`, reopen is `so`;
  Commits: `J` / `<Space>cp` older, `K` / `<Space>cn` newer, `]u` /
  `<Space>cu` next unread, `[u` previous unread, any window). `index.js`
  registers `files.setFilterHooks` (fallback, anchor) and, on
  'viewed-undone', puts the files window's cursor (in the files window)
  or the diff cursor on the file put back.
  Imports the feature modules directly.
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
  is 24px (= `LINE_H`); `--h-dhead` is read by `keys/cursor.js`. No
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
- Server fields the UI relies on: diff `{mode, base, target, patch,
  from, to, viewedRev, files[].{path, oldPath, status, additions, deletions, binary, large, hash, newLines, pid,
  review: {pid, unit, seen, n, rb, pieces: null | [{unit, path, pid, seen, n, rb, via: null | {path, pid, n}}]}}}`;
  `/api/viewed` `{rev, files[].{path, pid, review}}`; POST `/api/viewed`
  `{n0, rev, n}`; graph `{base, baseFound, head, truncated, hidden, rev,
  worktree: null | {units}, nodes[].{sha, parents, subject, author, date,
  refs[].{name, kind: head|current|branch|tag|remote}, subject, body, author, date, units: null | [{path, pid, seen, n, rb, via}]}}`;
  thread `anchor.{state, path, lines, target}`, `src`, `dirty`, `changedSinceComment`,
  `suggestCommit`, `waitingOn`, `sent`, `intent`, `lastAuthor`, `resolution.by`; `{type:"changed", what}` (`what: "viewed"` with
  `{rev, from, keys: [[path, pid, op]] | null, client?}`, no `wt`;
  `"refs"`); `hello.viewedRev`.
- Creating a thread posts `rev = diff.target`, `base = diff.base`; reads
  re-list `/api/threads?target=&base=` with the diff's own shas.
- localStorage (try/catch, per viewer): `vr:diffStyle`, `vr:filter`, `vr:hide-left`, `vr:show-threads` (desktop pane toggles,
  keys Space e / Space t), `vr:fileFilter` (`inbox` | `all`; an older
  vr's `vr:sort` and `vr:viewFilter` are removed at start), `vr:graph-h`
  (the commits section's height cap, px), `vr:folds:<wt>` (`{diff, tree}` shut folders per
  worktree; an older vr's `vr:fold:<dir>` keys migrate once), `vr:w-left`,
  `vr:w-right`. The diff style comes from the store only, never the URL; phone
  widths render unified without changing it. Legacy (viewed marks are
  server-side now): `vr:viewed:<path>:<hash>` is migrated the first time
  its file shows, then removed (`files.migrateLegacy`); `vr:viewed-at:*`
  is removed at start.
  Key bindings: `vr-ui/keys/bindings.js` (`?` in the UI).
- Composer and reply box: Ctrl/Cmd+Enter submits; plain Enter is a newline.
  Thread updates keep focus/selection in a card's textarea.
- Bus events: `files`, `tree`, `threads`, `file-rendered`, `repaint`,
  `mouse-line`, `file-cursor`, `set-win`, `max-toggled`, `seen-reverted`
  (a viewed write failed and its keys went back: `files.syncReview`), `open-thread` (tid,
  or null on close; emitted after the diff scroll starts), `fold` (f: a file
  folded or unfolded), `reset` (worktree switch), `narrow` (the 900px
  breakpoint or the diff pane's `SPLIT_MIN` was crossed; files re-render to
  `effectiveStyle()`).
- **Repin N** (Space u, `actions.REPIN`) posts `/api/threads/repin-auto`
  once for the worktree; N is `model.toRepin`'s count. Nothing in the UI
  starts a Claude run. The UI does not read `changedSinceComment`. URL: `?wt=&base=&mode=&from=&to=` (`base` the diff base, absent for the default; `from`/`to` full shas or `worktree`; history entries per picked view; `popstate`
  re-reads it).
