// App state, persistence, URL and the notification bus. The server is the
// source of truth for diffs and threads; S holds the last payloads plus the
// view state derived from them.

import { validFilter } from './viewfilter.js';

export const S = {
  wt: null,
  artifactTitle: null, // Set while the Deck reader is open.
  // The base the URL picks (?base=), null for the server's default
  // (VR_BASE, else the remote's default branch). Every request carries it
  // (api.js common params); S.baseRef is what the server resolved.
  base: null,
  worktrees: [],
  repo: '',
  otherReviews: [], // this worktree's reviews of other branches: [{key, branch, threads}] (/api/threads)
  home: null, // the worktree `vr open` started the server for (/api/worktrees)
  baseRef: '',
  mode: 'worktree', // worktree | head | commits
  from: null,
  to: null,
  diffStyle: 'unified', // unified | split
  landing: false, // the URL named no view: data.land picks one (the oldest commit with something to read)
  viewFilter: 'inbox', // which files show (viewfilter.FILTERS: inbox | all), per browser
  hiddenCount: 0, // files the view filter hides now (files.applyViewFilter)
  inboxClear: false, // the view's inbox is empty: every file shows, collapsed (files.applyViewFilter)
  diff: null, // last /api/diff payload
  log: null, // last /api/graph payload ({nodes, worktree, base, ...}), or {error}
  logStale: false, // a viewed event came that the graph's rb / aliases may not reflect
  // Viewed (review.js): seenKey -> {on, n}, the last event of every key
  // this page knows; viewedRev the history's rev it reflects; pendingSeen
  // seenKey -> token of a local toggle not yet confirmed (its value wins
  // until then); heldSeen seenKey -> {on, n}, the latest entry from the
  // server for a pending key (settling keeps it when it is later); client
  // this tab's id (its own events are skipped); viewEpoch bumps when the
  // view resets (a write still lands; its answer no longer settles keys).
  seen: new Map(),
  viewedRev: 0,
  pendingSeen: new Map(),
  heldSeen: new Map(),
  client: newClient(),
  viewEpoch: 0,
  opSeq: 0,
  files: [], // [{meta, fd, idx, sec, head, body, inst, rendered, viewed, collapsed, folder, threads, ghostList}]
  byPath: new Map(), // path (and old path of a rename) -> file
  folders: null, // Map dir -> {dir, files, el, head, threadsEl, collapsed, treeShut}
  commonDir: '', // directory prefix every changed file shares
  threads: [],
  threadsLoaded: false, // a /api/threads list arrived for this view
  threadsError: null, // why the first list failed
  byId: new Map(),
  cards: new Map(), // tid -> Card
  filter: 'open', // a FILTERS key (model.js), per worktree (filterKey)
  draft: null, // {f, side, start, end, top, key, stale}: stale when its lines left a rebuilt diff
  cursorId: null, // keyboard cursor in the thread list: a thread id
  openThread: null, // thread shown in full in the panel
  stickyThread: null, // thread kept in the list whatever the filter (model.visibleThreads)
  stickyTop: false, // ...shown first, as 'outside filter' (opened from elsewhere)
  gone: null, // {name, what, removed, msg}: the worktree shown was deleted on disk or removed (data.worktreeGone)
  diffError: null, // why the diff failed to load, while none is on screen
  panelOnly: [], // threads whose file is not in this diff
  layout: {
    hidden: { left: false, right: false }, // side panes toggled off
    max: null, // maximized zone: 'tree' | 'diff' | 'threads' | null
    win: 'diff', // keyboard window: 'tree' | 'diff' | 'threads'
  },
};

function newClient() {
  const r = globalThis.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now();
  return r.replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
}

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

// Viewed marks made by an older vr, in localStorage: 'viewed:<path>:<hash>'
// (the file's patch hash, which /api/diff still sends) and
// 'viewed-at:<scope>:<path>'. The history is server-side now
// (/api/viewed); data.js migrates an old mark the first time its file
// shows (legacyViewed, then dropLegacy), and main() drops every
// 'viewed-at:' key. dropLegacyViewed() is for the release after.
export function legacyViewed(path, hash) {
  return !!store.get(`viewed:${path}:${hash || 'nohash'}`, false);
}

export function dropLegacy(path, hash) {
  store.del(`viewed:${path}:${hash || 'nohash'}`);
}

function dropPrefix(prefix) {
  try {
    const ks = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('vr:' + prefix)) ks.push(k);
    }
    for (const k of ks) localStorage.removeItem(k);
  } catch {
    /* private mode: nothing stored */
  }
}

export const dropLegacyViewedAt = () => dropPrefix('viewed-at:');
export const dropLegacyViewed = () => dropPrefix('viewed:');

// A view that follows the working tree (Worktree, HEAD, or commits
// ending at the worktree): a git change or refocus reloads it. A view of
// commits only never changes.
export function liveView() {
  return S.mode !== 'commits' || S.to === 'worktree';
}

// The thread filter is kept per worktree: 'Unpinned' picked for one
// worktree's triage must not open another on an empty list.
export function filterKey(wt) {
  return `filter:${wt || ''}`;
}

// Folder folds, per worktree: 'folds:<wt>' = {diff: [dirs], tree: [dirs]},
// the shut folders of the diff (d.collapsed) and of the tree (d.treeShut;
// '' is the root). Gone when both are empty.
const foldsKey = (wt) => `folds:${wt || ''}`;

function readFolds(wt) {
  const o = store.get(foldsKey(wt), null);
  const list = (x) => (Array.isArray(x) ? x.filter((d) => typeof d === 'string') : []);
  return { diff: list(o && o.diff), tree: list(o && o.tree) };
}

// which: 'diff' | 'tree'.
export function isFolded(dir, which) {
  return readFolds(S.wt)[which].includes(dir || '');
}

export function setFolded(dir, which, shut) {
  const o = readFolds(S.wt);
  const k = dir || '';
  const has = o[which].includes(k);
  if (has === !!shut) return;
  o[which] = shut ? [...o[which], k] : o[which].filter((d) => d !== k);
  if (!o.diff.length && !o.tree.length) store.del(foldsKey(S.wt));
  else store.set(foldsKey(S.wt), o);
}

// An older vr kept folds for every worktree at once: 'fold:<dir>' ('/' for
// the root). The first worktree opened after the upgrade takes them, as
// both diff and tree folds; then they are dropped ('folds:' is not under
// 'fold:').
export function migrateLegacyFolds(wt) {
  try {
    if (localStorage.getItem('vr:' + foldsKey(wt)) != null) return;
    const dirs = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('vr:fold:')) {
        const x = k.slice('vr:fold:'.length);
        dirs.push(x === '/' ? '' : x);
      }
    }
    if (!dirs.length) return;
    store.set(foldsKey(wt), { diff: dirs, tree: [...dirs] });
    dropPrefix('fold:');
  } catch {
    /* private mode: nothing stored */
  }
}

// --- url state: ?wt=&base=&mode=&from=&to= -------------------------------------

const MODES = ['worktree', 'head', 'commits'];

// The view the URL names. Returns a note when part of it was dropped (an
// unknown mode); the server validates the rest (the worktree, the shas)
// and data.js falls back from what it refuses.
export function readUrl() {
  const p = new URLSearchParams(location.search);
  const mode = p.get('mode') || 'worktree';
  const ok = MODES.includes(mode);
  S.landing = !p.has('mode');
  S.wt = p.get('wt');
  S.base = p.get('base') || null;
  S.mode = ok ? mode : 'worktree';
  S.from = S.mode === 'commits' ? p.get('from') : null;
  S.to = S.mode === 'commits' ? p.get('to') : null;
  return ok ? null : `Unknown compare mode '${mode}'; showing worktree`;
}

// Per browser: the diff style and the file filter.
export function readPrefs() {
  S.diffStyle = store.get('diffStyle', 'unified');
  // 'fileFilter' (inbox | all): an older vr's 'viewFilter' (four filters)
  // and 'sort' are dropped, so every browser starts on Inbox.
  S.viewFilter = validFilter(store.get('fileFilter', 'inbox'));
  store.del('viewFilter');
  store.del('sort');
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
export function effectiveOverflow() {
  return isNarrow() || S.centerNarrow ? 'wrap' : 'scroll';
}

export function effectiveStyle() {
  return isNarrow() || S.centerNarrow ? 'unified' : S.diffStyle;
}

export function viewQuery() {
  const p = new URLSearchParams();
  if (S.wt) p.set('wt', S.wt);
  if (S.base) p.set('base', S.base);
  if (S.mode !== 'worktree') p.set('mode', S.mode);
  if (S.mode === 'commits') {
    // One commit is to= alone (the server reads it as from = to).
    if (S.from && S.from !== S.to) p.set('from', S.from);
    if (S.to || S.from) p.set('to', S.to || S.from);
  }
  return '?' + p.toString();
}

// push: a view the user picked (a mode, a commit, a worktree) gets its own
// history entry, so Back returns to the previous view (app.js handles
// popstate); corrections and reloads replace the current entry.
export function writeUrl({ push = false } = {}) {
  const q = viewQuery();
  if (q === location.search) return;
  if (push) history.pushState(null, '', q);
  else history.replaceState(null, '', q + location.hash);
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
// the diff pane's SPLIT_MIN, was crossed), 'filtered' (the view filter
// showed or hid files: files.applyViewFilter), 'view-filter' (the filter
// itself changed), 'viewed-undone' (f: u or a toast's Undo put f back:
// the key cursor goes to it).

const subs = new Map();

// The history's events from..rev reached this page (a write's answer, an
// event): viewedRev moves to rev when they follow on from it; false, and
// unmoved, on a gap (events before `from` never arrived).
export function advanceViewed(from, rev) {
  if (!(from <= S.viewedRev + 1)) return false;
  S.viewedRev = Math.max(S.viewedRev, rev || 0);
  return true;
}

export function on(e, fn) {
  if (!subs.has(e)) subs.set(e, []);
  subs.get(e).push(fn);
}

export function emit(e, ...a) {
  for (const fn of subs.get(e) || []) fn(...a);
}
