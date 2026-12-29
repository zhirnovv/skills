// App state, persistence, URL and the notification bus. The server is the
// source of truth for diffs and threads; S holds the last payloads plus the
// view state derived from them.

import { validFilter } from './viewfilter.js';

export const S = {
  wt: null,
  artifactTitle: null, // Set while the Deck reader is open.
  // The base the URL picks (?base=), null for the server's default
  // (DECK_BASE, else the remote's default branch). Every request carries it
  // (api.js common params); S.baseRef is what the server resolved.
  base: null,
  worktrees: [],
  repo: '',
  otherReviews: [], // this worktree's reviews of other branches: [{key, branch, threads}] (/api/threads)
  home: null, // the worktree `deck open` started the server for (/api/worktrees)
  baseRef: '',
  mode: 'worktree', // worktree | head | commits
  from: null,
  to: null,
  surface: 'commits', // the center pane, independent of the selected range
  get structure() { return this.surface === 'structure'; },
  get commits() { return this.surface === 'commits'; },
  structurePath: '',
  // What the code shows: '' everything, 'src/' a folder ('./' the root's own
  // files), else one path. focusView is the view it was picked in.
  focus: '',
  focusView: null,
  tab: '', // Outline | Source while the focused file shows one (fileview.js)
  diffStyle: 'unified', // unified | split
  landing: false, // Code with no range starts at the oldest commit with something to read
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

// Deck was called vr until 0.26. Keep what this browser saved then.
try {
  const old = Object.keys(localStorage).filter((k) => k.startsWith('vr:'));
  for (const k of old) {
    const now = 'deck:' + k.slice(3);
    if (localStorage.getItem(now) == null) localStorage.setItem(now, localStorage.getItem(k));
    localStorage.removeItem(k);
  }
} catch {
  /* private mode, quota: ignore */
}

export const store = {
  get(k, d) {
    try {
      const v = localStorage.getItem('deck:' + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('deck:' + k, JSON.stringify(v));
    } catch {
      /* private mode, quota: ignore */
    }
  },
  del(k) {
    try {
      localStorage.removeItem('deck:' + k);
    } catch {
      /* ignore */
    }
  },
};

// Viewed marks made by an older deck, in localStorage: 'viewed:<path>:<hash>'
// (the file's patch hash, which /api/diff still sends) and
// 'viewed-at:<scope>:<path>'. The history is server-side now
// (/api/viewed); data.js migrates an old mark the first time its file
// shows (legacyViewed, then dropLegacy), and main() drops every
// 'viewed-at:' key.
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
      if (k && k.startsWith('deck:' + prefix)) ks.push(k);
    }
    for (const k of ks) localStorage.removeItem(k);
  } catch {
    /* private mode: nothing stored */
  }
}

export const dropLegacyViewedAt = () => dropPrefix('viewed-at:');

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

// Fold (or open) dirs in each of which ('diff', 'tree'), in one write.
export function setFolded(dirs, which, shut) {
  const o = readFolds(S.wt);
  for (const w of which) {
    const set = new Set(o[w]);
    for (const d of dirs) shut ? set.add(d || '') : set.delete(d || '');
    o[w] = [...set];
  }
  if (!o.diff.length && !o.tree.length) store.del(foldsKey(S.wt));
  else store.set(foldsKey(S.wt), o);
}

// An older deck kept folds for every worktree at once: 'fold:<dir>' ('/' for
// the root). The first worktree opened after the upgrade takes them, as
// both diff and tree folds; then they are dropped ('folds:' is not under
// 'fold:').
export function migrateLegacyFolds(wt) {
  try {
    if (localStorage.getItem('deck:' + foldsKey(wt)) != null) return;
    const dirs = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('deck:fold:')) {
        const x = k.slice('deck:fold:'.length);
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

// --- url state: ?wt=&base=&mode=&from=&to=&file= -------------------------------------

const MODES = ['worktree', 'head', 'commits'];

// The view the URL names. Returns a note when part of it was dropped (an
// unknown mode); the server validates the rest (the worktree, the shas)
// and data.js falls back from what it refuses.
export function readUrl() {
  const p = new URLSearchParams(location.search);
  const mode = p.get('mode') || 'worktree';
  const ok = MODES.includes(mode);
  const view = p.get('view');
  S.surface = ['commits', 'structure', 'code'].includes(view) ? view : p.has('mode') ? 'code' : 'commits';
  S.landing = !p.has('mode') && S.surface === 'code';
  S.wt = p.get('wt');
  S.base = p.get('base') || null;
  S.mode = ok ? mode : 'worktree';
  // One commit is to= alone (viewQuery): from is the same commit.
  S.from = S.mode === 'commits' ? p.get('from') || p.get('to') : null;
  S.to = S.mode === 'commits' ? p.get('to') : null;
  S.focus = (S.surface === 'code' && p.get('file')) || '';
  S.focusView = null;
  return ok ? null : `Unknown compare mode '${mode}'; showing worktree`;
}

// Per browser: the diff style and the file filter.
export function readPrefs() {
  S.diffStyle = store.get('diffStyle', 'unified');
  // 'fileFilter' (inbox | all): an older deck's 'viewFilter' (four filters)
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
  if (S.surface !== 'code') p.set('view', S.surface);
  if (S.base) p.set('base', S.base);
  if (S.mode !== 'worktree' || S.surface === 'code') p.set('mode', S.mode);
  if (S.mode === 'commits') {
    // One commit is to= alone (the server reads it as from = to).
    if (S.from && S.from !== S.to) p.set('from', S.from);
    if (S.to || S.from) p.set('to', S.to || S.from);
  }
  if (S.surface === 'code' && S.focus) p.set('file', S.focus);
  return '?' + p.toString();
}

// Whether the focus holds path.
export function inFocus(path, focus = S.focus) {
  if (!focus) return true;
  if (focus === './') return !path.includes('/');
  return focus.endsWith('/') ? path.startsWith(focus) : path === focus;
}

// The commits a query shows, whatever the level or the file.
export function rangeOf(query) {
  const p = new URLSearchParams(query);
  return [...['wt', 'base', 'from', 'to'].map((k) => p.get(k) || ''), p.get('mode') || 'worktree'].join('\n');
}

// push: a view the user picked (a mode, a commit, a worktree) gets its own
// history entry, so Back returns to the previous view (app.js handles
// popstate); corrections and reloads replace the current entry.
// The new entry remembers the view it was opened from (trail-model.js).
export function writeUrl({ push = false } = {}) {
  const q = viewQuery();
  if (q === location.search) return;
  if (push && !joined) {
    history.pushState({ from: { q: location.search, did } }, '', q);
    emit('trail');
  } else {
    const from = history.state?.from;
    history.replaceState(from ? { from } : null, '', q + location.hash);
  }
}

// What the reader clicked, for a view fn opens at once.
let did = null;
export function because(what, fn) {
  did = what;
  try {
    return fn();
  } finally {
    did = null;
  }
}

// The rest of one move: views fn opens don't get entries of their own.
let joined = false;
export function join(fn) {
  joined = true;
  try {
    return fn();
  } finally {
    joined = false;
  }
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
// the key cursor goes to it), 'focus' (S.focus changed: which files the
// code shows), 'level' (go to commits | structure | code), 'trail' (a new history
// entry), 'back' (h: the page before), 'up' (Escape: where you came from if that is above, else up a
// level), 'show-diff'.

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

// /api/diff parameters for the current compare mode; extra adds e.g. path.
export function diffQuery(extra) {
  return {
    wt: S.wt,
    mode: S.mode,
    from: S.mode === 'commits' ? S.from : null,
    to: S.mode === 'commits' ? S.to : null,
    ...extra,
  };
}

// The address of a file in the code, at a name in it.
export function codeUrl(path, at) {
  const q = new URLSearchParams({ wt: S.wt, mode: 'worktree', view: 'code', file: path });
  if (at) q.set('at', at);
  if (S.base) q.set('base', S.base);
  return '?' + q;
}
