// App state, persistence, URL and the notification bus. The server is the
// source of truth for diffs and threads; S holds the last payloads plus the
// view state derived from them.

export const S = {
  wt: null,
  worktrees: [],
  repo: '',
  otherReviews: [], // this worktree's reviews of other branches: [{key, branch, threads}] (/api/threads)
  home: null, // the worktree `vr open` started the server for (/api/worktrees)
  baseRef: 'ed/develop',
  mode: 'worktree', // worktree | head | since | commits
  from: null,
  to: null,
  diffStyle: 'unified', // unified | split
  sort: 'path', // path | viewed
  diff: null, // last /api/diff payload
  log: null, // last /api/log payload
  files: [], // [{meta, fd, idx, sec, head, body, inst, rendered, viewed, collapsed, folder, threads, ghostList}]
  byPath: new Map(), // path (and old path of a rename) -> file
  folders: null, // Map dir -> {dir, files, el, head, threadsEl, collapsed}
  commonDir: '', // directory prefix every changed file shares
  threads: [],
  threadsLoaded: false, // a /api/threads list arrived for this view
  threadsError: null, // why the first list failed
  byId: new Map(),
  cards: new Map(), // tid -> Card
  filter: 'open', // a FILTERS key (model.js), per worktree (filterKey)
  jobs: new Map(), // id -> job (+ _stream, _tools)
  draft: null, // {f, side, start, end, top, key, stale}: stale when its lines left a rebuilt diff
  cursorId: null, // keyboard cursor in the thread list: a thread id
  openThread: null, // thread shown in full in the panel
  stickyThread: null, // thread kept in the list whatever the filter (model.visibleThreads)
  stickyTop: false, // ...shown first, as 'outside filter' (opened from elsewhere)
  since: null, // tree of the last Claude Fix snapshot (the server's, in memory)
  gone: null, // {name, what, removed, msg}: the worktree shown was deleted on disk or removed (data.worktreeGone)
  diffError: null, // why the diff failed to load, while none is on screen
  panelOnly: [], // threads whose file is not in this diff
  layout: {
    hidden: { left: false, right: false }, // side panes toggled off
    max: null, // maximized zone: 'tree' | 'diff' | 'threads' | null
    win: 'diff', // keyboard window: 'tree' | 'diff' | 'threads'
  },
};

// --- persistence (per-viewer conveniences only) ------------------------------

export const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('vr:' + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('vr:' + k, JSON.stringify(v));
    } catch {
      /* private mode, quota: ignore */
    }
  },
  del(k) {
    try {
      localStorage.removeItem('vr:' + k);
    } catch {
      /* ignore */
    }
  },
};

// f's viewed mark at a version of its patch (hash; default its own).
export function viewedKey(f, hash = f.meta.hash) {
  return `viewed:${f.meta.path}:${hash || 'nohash'}`;
}

// The version (hash) of a path last marked viewed, per compare view: a
// file whose viewedKey misses but whose path has one changed since it was
// viewed. Each view diffs other trees (Worktree has the uncommitted edits,
// HEAD not; a commit range its own commits), so one file has a patch per
// view: comparing across views would call every switch a change, and
// un-marking in one would drop the other's mark.
export function viewedAtKey(f) {
  return `viewed-at:${viewScope()}:${f.meta.path}`;
}

function viewScope() {
  const d = S.diff || {};
  const mode = d.mode || S.mode;
  return mode === 'commits' ? `commits:${d.from || ''}..${d.to || ''}` : mode;
}

// The thread filter is kept per worktree: 'Unpinned' picked for one
// worktree's triage must not open another on an empty list.
export function filterKey(wt) {
  return `filter:${wt || ''}`;
}

export function foldKey(dir) {
  return 'fold:' + (dir || '/');
}

// --- url state: ?wt=&mode=&from=&to= -------------------------------------------

const MODES = ['worktree', 'head', 'since', 'commits'];

// The view the URL names. Returns a note when part of it was dropped (an
// unknown mode); the server validates the rest (the worktree, the shas)
// and data.js falls back from what it refuses.
export function readUrl() {
  const p = new URLSearchParams(location.search);
  const mode = p.get('mode') || 'worktree';
  const ok = MODES.includes(mode);
  S.wt = p.get('wt');
  S.mode = ok ? mode : 'worktree';
  S.from = S.mode === 'commits' ? p.get('from') : null;
  S.to = S.mode === 'commits' ? p.get('to') : null;
  return ok ? null : `Unknown compare mode '${mode}'; showing worktree`;
}

export function readPrefs() {
  S.diffStyle = store.get('diffStyle', 'unified');
  S.sort = store.get('sort', 'path');
}

// The 900px breakpoint (style.css): columns stack and the diff is unified.
export const NARROW = '(max-width: 900px)';
const isNarrow = () => window.matchMedia(NARROW).matches;

// A diff pane narrower than this renders unified: split columns would show
// a few dozen characters each (layout.initNarrow measures #center).
export const SPLIT_MIN = 720;

// The diff style files render in: the setting, except that phone widths and
// a narrow diff pane always get unified (without changing the stored
// setting).
export function effectiveStyle() {
  return isNarrow() || S.centerNarrow ? 'unified' : S.diffStyle;
}

// push: a view the user picked (a mode, a commit, a worktree) gets its own
// history entry, so Back returns to the previous view (app.js handles
// popstate); corrections and reloads replace the current entry.
export function writeUrl({ push = false } = {}) {
  const p = new URLSearchParams();
  if (S.wt) p.set('wt', S.wt);
  if (S.mode !== 'worktree') p.set('mode', S.mode);
  if (S.mode === 'commits') {
    // One commit is to= alone (the server reads it as from = to).
    if (S.from && S.from !== S.to) p.set('from', S.from);
    if (S.to || S.from) p.set('to', S.to || S.from);
  }
  const q = '?' + p.toString();
  if (q === location.search) return;
  if (push) history.pushState(null, '', q);
  else history.replaceState(null, '', q);
}

// --- bus ------------------------------------------------------------------------
// Events: 'files-will-build' and 'files' (file list rebuilt), 'tree' (tree
// re-rendered), 'threads' (thread list replaced), 'file-rendered' (f),
// 'repaint', 'mouse-line' (f, side, line), 'file-cursor' (f, {keepThread}),
// 'set-win' (w), 'max-toggled', 'layout-will-change' / 'layout-changed'
// (around a change of the panes' geometry: layout.reflow), 'open-thread'
// (tid, or null when closed: opened from the panel, a tinted line, a key or
// elsewhere), 'fold' (f: a file folded or unfolded), 'reset' (worktree
// switch: drop every per-view cursor), 'narrow' (the 900px breakpoint, or
// the diff pane's SPLIT_MIN, was crossed).

const subs = new Map();

export function on(e, fn) {
  if (!subs.has(e)) subs.set(e, []);
  subs.get(e).push(fn);
}

export function emit(e, ...a) {
  for (const fn of subs.get(e) || []) fn(...a);
}
