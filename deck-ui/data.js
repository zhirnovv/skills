// Loading from the server: worktrees, the commit graph, diff, viewed
// state, threads; the start-up and Refresh paths; history navigation
// between views.

import { $, h, put, retryBtn } from './dom.js';
import { get, setOnGone, resetEpoch, setCommonParams } from './api.js';
import { S, store, filterKey, readUrl, writeUrl, emit, liveView, diffQuery } from './state.js';
import { shortSha, baseName, normPath } from './fmt.js';
import { toast, toastError } from './toast.js';
import { renderWorktrees, renderCompare, renderCommits, resetCommitAnchor, seedCommitAnchor, landingId } from './controls.js';
import { buildFiles, destroyFile, syncReview, migrateLegacy, markImplied, adoptUnits, renderViewNote, clearUndo } from './files.js';
import { ingest, reviewEntries, unitEntries } from './review.js';
import { renderTree } from './tree.js';
import { setThreads, renderPanel } from './panel.js';
import { closeDraft } from './composer.js';
import { oneAtATime } from './oneatatime.js';
import { setHot } from './ranges.js';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);


// --- start-up -------------------------------------------------------------------

// The first load: the worktree list decides which worktree shows, then
// live updates, log and diff. When the list fails nothing else can
// load: the status says why and offers a retry (Refresh does the same).
export async function start() {
  const status = $('#diff-status');
  $('#center').classList.add('no-snapshot');
  status.classList.remove('startup-error');
  put(status, 'Loading…');
  status.hidden = false;
  try {
    await loadWorktrees();
  } catch (e) {
    const why = e.status ? `The Deck server could not list worktrees: ${e.message}` : `${cap(e.message)}.`;
    put(status, h('div', null, why), retryBtn(start));
    status.classList.add('startup-error');
    return;
  }
  renderPanel(); // 'Loading threads…' until the list arrives
  emit('stream', 'connect');
  emit('worktree');
  await openView();
}

// The graph and the diff. A URL that names no view (S.landing) waits for
// the graph to pick one (land); else both load at once.
async function openView() {
  if (!S.landing) return Promise.all([S.commits ? loadLog() : scheduleLog(), loadDiff()]);
  const epoch = S.viewEpoch;
  await loadLog();
  if (epoch !== S.viewEpoch || !S.landing) return; // a view was picked meanwhile
  land();
  await loadDiff();
}

// The landing view: the oldest commit (or the uncommitted changes) with
// something to read, else the whole-branch Worktree view. Review goes
// older to newer from there (Next unread). The URL then names it.
function land() {
  S.landing = false;
  const id = S.log && !S.log.error ? landingId() : null;
  S.mode = id ? 'commits' : 'worktree';
  S.from = S.to = id;
}

// The worktree list first: when it no longer holds S.wt that answer
// decides what shows, not a 4xx from the log or diff. The loading note
// shows at once, not only once the list is in (a slow server would leave
// the click looking dead).
export async function refresh() {
  if (!S.worktrees.length) return start(); // the first load never got through
  if (S.gone) return recheckGone();
  emit('stream', 'ensure');
  showLoading();
  let ok;
  try {
    ok = await refreshWorktrees({ report: true });
  } catch (e) {
    // The server did not answer the list: it would not answer the rest.
    // A diff on screen stays; else the pane says it, with a Retry.
    if (!S.diff) return setStatus(h('div', null, `Could not refresh: ${e.message}`), retryBtn(refresh));
    showDiffState();
    toastError('Could not refresh', e);
    return;
  }
  if (ok) await Promise.all([scheduleLog(), refreshDiff()]);
}

// --- worktrees ------------------------------------------------------------------

async function fetchWorktrees() {
  const d = await get('/api/worktrees');
  S.worktrees = d.worktrees.filter((w) => w.exists !== false);
  S.repo = d.repo;
  S.home = d.home || null;
  S.baseRef = d.baseRef || S.baseRef;
  return d.worktrees;
}

// The worktree to show when the URL names none, or one that is not there:
// the one `deck open` started the server for (S.home), else the main
// checkout when it is on a branch to review, else any worktree on one
// (S.worktrees lists only those on disk), else the first.
function fallbackWt() {
  const ws = S.worktrees;
  const review = (w) => w.branch && w.branch !== S.baseRef && !S.baseRef.endsWith('/' + w.branch);
  return ws.find((w) => w.path === S.home) || ws.find((w) => w.path === S.repo && review(w))
    || ws.find(review) || ws[0] || null;
}

// The listed worktree (of list) a path names: written any way (normPath),
// or a directory inside it (the innermost worktree holding it).
function wtFor(list, path) {
  const p = normPath(path);
  if (!p) return null;
  let best = null;
  for (const w of list) {
    if (w.path === p) return w;
    if (p.startsWith(w.path + '/') && (!best || w.path.length > best.path.length)) best = w;
  }
  return best;
}

// Lists the worktrees and settles S.wt: the URL's when it names a listed
// worktree on disk (the URL is then corrected to its plain path, without
// a word), else a fallback (in its default view), with a toast naming
// what was asked for.
async function loadWorktrees() {
  const all = await fetchWorktrees();
  const want = S.wt;
  const w = want && wtFor(all, want);
  if (w && w.exists !== false) {
    if (w.path !== want) {
      S.wt = w.path;
      writeUrl();
    }
  } else {
    const to = fallbackWt();
    S.wt = to && to.path;
    // The URL's view (a commit, a range) belongs to the worktree asked
    // for: another one lands (openView). A URL naming no worktree keeps
    // its view.
    if (want) {
      // Never resolve a document against the fallback worktree.
      if (location.hash.startsWith('#artifact=')) history.replaceState(null, '', location.search);
      S.mode = 'worktree';
      S.from = S.to = null;
      S.landing = S.surface === 'code';
    }
    if (want && to) {
      toast(w
        ? `${w.name} no longer exists on disk (its threads stay in the deck archive); showing ${to.name}`
        : `No worktree of this repo at ${want}; showing ${to.name}`);
    }
    writeUrl();
  }
  renderWorktrees();
  emit('title');
}

// Branch names and the list after a git change, a reconnect or a
// Refresh, checking S.wt against it: deleted on disk is worktreeGone, and
// so is no longer listed by the same repo (`git worktree remove`); not
// listed because the server now serves another repo falls back to a
// listed worktree with a toast, as start-up does. False when S.wt was
// not good (the notice or the fallback has taken over); true otherwise,
// also when the list could not be fetched (the next load reports the
// server), unless report: then that failure is thrown (Refresh says it
// at once, not after the diff's own timeout).
export async function refreshWorktrees({ report = false } = {}) {
  const wt = S.wt, repo = S.repo;
  let all;
  try {
    all = await fetchWorktrees();
  } catch (e) {
    if (report) throw e;
    return true;
  }
  if (wt !== S.wt) return false; // another call settled it meanwhile
  const st = wt ? settleWorktree(all, repo) : 'ok';
  if (st === 'gone' || (st === 'removed' && !S.gone)) {
    worktreeGone('', { removed: st === 'removed' });
    return false;
  }
  const to = st === 'other' && !S.gone && fallbackWt();
  if (to) {
    toast(`The Deck server now serves ${baseName(S.repo)}, not ${baseName(repo)}; showing ${to.name}`);
    switchWorktree(to.path, { push: false });
    return false;
  }
  renderWorktrees();
  emit('title');
  return true;
}

// What a fresh worktree list (all) says about S.wt: 'ok' (listed, on
// disk), 'gone' (listed, deleted on disk), 'removed' (no longer listed
// while the server still serves repo: `git worktree remove`) or 'other'
// (not listed: the server now serves another repo).
function settleWorktree(all, repo = S.repo) {
  const w = all.find((x) => x.path === S.wt);
  if (w) return w.exists === false ? 'gone' : 'ok';
  return S.repo === repo ? 'removed' : 'other';
}

// --- the commit graph ---------------------------------------------------------------

// /api/graph: the Commits menu's rows, their refs and each commit's units
// with their viewed state (into the seen map). refsOnly: only refs moved
// (a fetch, a tag), so the uncommitted node can't have changed: the server
// skips its snapshot and the last one is kept (a reload with HEAD moved
// meanwhile asks for it after all). One at a time (oneatatime.js).
export const loadLog = oneAtATime(fetchLog, (a, b) => ({ refsOnly: !!(a?.refsOnly && b?.refsOnly) }));

async function fetchLog({ refsOnly = false } = {}) {
  const wt = S.wt;
  const prev = S.log;
  const keep = refsOnly && prev && !prev.error && prev.wt === wt;
  let log;
  try {
    log = await get('/api/graph', { wt, uncommitted: keep ? 0 : null }, { latest: 'log' });
  } catch (e) {
    if (e.quiet) return;
    if (prev && !prev.error && prev.wt === wt) { // the commits on screen stay
      toastError('Could not refresh the commits', e, { key: 'log' });
      return;
    }
    S.log = { wt, nodes: [], error: e.message };
    renderCommits();
    return;
  }
  if (log.worktreeChecked === false) {
    if (!(prev && prev === S.log && prev.wt === log.wt && prev.head === log.head)) return fetchLog();
    log.worktree = prev.worktree;
  }
  for (const n of log.nodes) ingest(S.seen, unitEntries(n.units), S.pendingSeen, S.heldSeen);
  if (log.worktree) ingest(S.seen, unitEntries(log.worktree.units), S.pendingSeen, S.heldSeen);
  S.viewedRev = Math.max(S.viewedRev, log.rev || 0);
  S.log = log;
  S.logStale = false;
  noteLostPick(prev, log);
  seedCommitAnchor();
  renderCommits();
  adoptUnits();
}

// One graph load for a burst of asks (a commit fires both a git and a refs
// event; start-up and a reconnect ask too). The promise settles once the
// load that serves the ask is done. refsOnly when every ask in the burst
// was for moved refs.
let logT = null, logWait = null;
export function scheduleLog({ refsOnly = false } = {}) {
  if (!logWait) {
    let done;
    logWait = { p: new Promise((r) => { done = r; }), done, refsOnly: true };
  }
  const w = logWait;
  if (!refsOnly) w.refsOnly = false;
  // Not pushed back by each ask: steady Git activity would never load.
  logT ??= setTimeout(() => {
    logT = logWait = null;
    loadLog({ refsOnly: w.refsOnly }).finally(w.done);
  }, 250);
  return w.p;
}

// In commits mode, a picked commit that the new graph no longer has (an
// amend, a rebase) still shows; say so once. A picked worktree that is
// clean now shows HEAD's tree.
function noteLostPick(prev, log) {
  if (S.mode !== 'commits' || !prev || !prev.nodes || prev.wt !== log.wt) return;
  const had = (sha, g) => (sha === 'worktree' ? !!g.worktree : g.nodes.some((c) => c.sha === sha));
  const lost = [...new Set([S.to, S.from])].filter((sha) => sha && had(sha, prev) && !had(sha, log));
  if (lost.includes('worktree')) {
    toast('The worktree has no uncommitted changes now', '', null, { key: 'lost-worktree' });
  }
  const gone = lost.filter((sha) => sha !== 'worktree');
  if (gone.length) {
    toast(`${gone.map(shortSha).join(', ')} left the branch (amended or rebased); the diff still shows the old commit`, '', null, { key: 'lost-pick' });
  }
}

// --- viewed ---------------------------------------------------------------------

// /api/viewed: the review facts of the view on screen without its patch,
// after a viewed event this page could not apply (a gap, too many keys).
// A file whose own change differs from the one shown means the diff is
// stale: a live view reloads it.
let reviewT = null;
export function reviewSoon() {
  clearTimeout(reviewT);
  reviewT = setTimeout(loadReview, 250);
}

async function loadReview() {
  if (!S.wt || !S.diff || S.diff.structure) return;
  const diff = S.diff;
  let r;
  try {
    r = await get('/api/viewed', diffQuery(), { latest: 'viewed' });
  } catch (e) {
    if (!e.quiet) toastError('Could not refresh viewed marks', e, { key: 'viewed-load' });
    return;
  }
  if (S.diff !== diff) return;
  S.viewedRev = Math.max(S.viewedRev, r.rev || 0);
  let stale = r.files.length !== S.files.length;
  for (const x of r.files) {
    ingest(S.seen, reviewEntries(x.review, x.path), S.pendingSeen, S.heldSeen);
    const f = S.byPath.get(x.path);
    if (f && f.meta.path === x.path && f.meta.pid === x.pid) f.meta.review = x.review;
    else stale = true;
  }
  if (stale && liveView()) refreshDiff();
  syncReview();
}

// --- diff -----------------------------------------------------------------------

// The view the diff on screen belongs to; a failed switch goes back to it.
let shown = null; // {mode, from, to}

function setStatus(...kids) {
  const status = $('#diff-status');
  $('#center').classList.toggle('no-snapshot', !!kids.length && !S.diff);
  status.classList.remove('busy');
  put(status, ...kids);
  status.hidden = !kids.length;
}

// With a diff on screen the loading note is a small pill kept in view
// (sticky) over it; without one it is the pane's placeholder.
function showLoading() {
  const status = $('#diff-status');
  $('#center').classList.toggle('no-snapshot', !S.diff);
  put(status, S.commits ? 'Loading commits…' : S.structure ? 'Loading paths…' : 'Loading diff…');
  status.classList.toggle('busy', S.files.length > 0);
  status.hidden = false;
}

function showDiffState() {
  if (S.diff?.structure && S.surface === 'code') setStatus('Could not load code.', retryBtn(() => loadDiff()));
  else if (S.files.length) setStatus();
  else setStatus('No changes in this view.');
}

// push: the load shows a view the user picked; it gets a history entry
// once it loaded (a failed switch leaves no entry behind).
let request = 0, diffNow = null;
export function loadDiff(opts = {}) {
  if (opts.push) S.landing = false;
  const p = diffNow = fetchDiff(opts).finally(() => { if (diffNow === p) diffNow = null; });
  return p;
}

// The same view again, for code that changed. It never replaces a load on
// its way: that one finishes, and one more follows for all who asked.
export const refreshDiff = oneAtATime(async () => {
  const epoch = S.viewEpoch;
  while (diffNow) await diffNow.catch(() => {});
  if (epoch === S.viewEpoch) await loadDiff({ keepScroll: true });
});

async function fetchDiff({ keepScroll, push }) {
  const id = ++request;
  const epoch = S.viewEpoch;
  const latest = () => request === id && epoch === S.viewEpoch;
  if (!push) writeUrl();
  renderCompare();
  renderCommits({ selectionOnly: true });
  showLoading();
  const switching = push && S.mode === 'commits';
  $('#structure').inert = !!switching;
  if (switching) {
    // Paint the graph selection immediately, fetch only the last pick in a burst.
    await new Promise(resolve => setTimeout(resolve, 85));
    if (!latest()) return;
  }
  let d;
  try {
    const structure = S.surface !== 'code' && !S.draft ? 1 : null;
    d = await get('/api/diff', diffQuery({ structure }), { latest: 'diff' });
  } catch (e) {
    return e.quiet || !latest() ? undefined : diffFailed(e);
  } finally {
    if (latest()) $('#structure').inert = false;
  }
  if (!latest()) return;
  if (d.structure && S.surface === 'code') return loadDiff({ keepScroll, push });
  S.gone = null; // a worktree that came back
  S.diffError = null;
  if (d.mode === 'commits' && d.to) {
    // The server's full shas: the picker matches its rows by them, and a
    // bare ?mode=commits becomes the HEAD commit it showed.
    S.from = d.from;
    S.to = d.to;
    seedCommitAnchor();
  }
  writeUrl({ push });
  shown = { mode: S.mode, from: S.from, to: S.to };
  const broken = S.files.some((f) => f.broken);
  const same = !broken && S.diff && S.diff.base === d.base && S.diff.target === d.target && S.diff.patch === d.patch && S.diff.mode === d.mode;
  if (d.structure) {
    S.diff = d;
    if (!same) buildFiles(false);
    else emit('structure-refresh');
    renderCompare();
    renderCommits({ selectionOnly: true });
    setStatus();
    return loadThreads();
  }
  for (const meta of d.files) ingest(S.seen, reviewEntries(meta.review, meta.path), S.pendingSeen, S.heldSeen);
  S.viewedRev = Math.max(S.viewedRev, d.viewedRev || 0);
  S.diff = d;
  renderCompare();
  renderCommits();
  if (same) {
    if (S.structure) emit('structure-refresh');
    // The same patch: the files stay, with this load's review facts.
    for (const meta of d.files) {
      const f = S.byPath.get(meta.path);
      if (f && f.meta.path === meta.path) f.meta = meta;
    }
    syncReview();
  } else {
    buildFiles(keepScroll);
  }
  migrateLegacy();
  markImplied();
  showDiffState();
  await loadThreads();
}

// Each failure shows once: as a toast over a diff that stays on screen,
// or as the placeholder when there is none.
async function diffFailed(e) {
  // The server refused the view itself (an unknown commit or mode): show
  // the worktree instead.
  if (S.mode !== 'worktree' && e.status >= 400 && e.status < 500) {
    toast(`${cap(e.message)}; showing worktree`);
    S.mode = 'worktree';
    S.from = S.to = null;
    return loadDiff();
  }
  // A worktree view refused: the server may no longer know the worktree
  // (refreshWorktrees then says so and falls back).
  if (e.status >= 400 && e.status < 500 && !(await refreshWorktrees())) return;
  if (S.diff && shown) {
    // A failed switch (or refresh): keep the diff on screen and its labels.
    S.mode = shown.mode;
    S.from = shown.from;
    S.to = shown.to;
    writeUrl();
    renderCompare();
    renderCommits();
    showDiffState();
    if (S.structure) emit('structure-refresh');
    toastError('Could not load the diff', e);
    return;
  }
  setStatus(h('div', null, `Could not load the diff: ${e.message}`),
    retryBtn(() => loadDiff()));
  // The panel still lists the threads, saying they are not placed (the
  // tree shows nothing rather than '0 files').
  S.diffError = e.message;
  renderTree();
  loadThreads();
}

// Back / forward: show the view the URL names. Another base is another
// review of the worktree: everything reloads, as for a worktree switch.
export function applyUrl() {
  const wt = S.wt, base = S.base;
  const note = readUrl();
  if (note) toast(note);
  if (!S.wt) S.wt = wt;
  if (S.wt !== wt || S.base !== base) return switchWorktree(S.wt, { push: false, mode: S.landing ? null : S.mode, from: S.from, to: S.to });
  if (S.landing) land();
  return loadDiff({ keepScroll: false });
}

// --- threads --------------------------------------------------------------------

// One threads load at a time (oneatatime.js): `await loadThreads()` always
// means S.threads reflects a fetch that started after the call. A load for
// a view that is gone (resetView) is dropped (api.js latest). Without a
// diff (it failed to load) the threads are read against the worktree.
export const loadThreads = oneAtATime(fetchThreads);

// A load asked against a diff that another has replaced meanwhile (a
// reconnect, a git change) is dropped, its error too ('unknown target'
// for a tree the restarted server no longer has): the new diff's own
// load follows.
async function fetchThreads() {
  const wt = S.wt, diff = S.diff;
  if (!wt) return;
  let d;
  try {
    d = await get('/api/threads', { wt, target: diff && diff.target, base: diff && diff.base }, { latest: 'threads' });
  } catch (e) {
    if (e.quiet || S.diff !== diff) return;
    // Before the first list the panel shows the error; after, a toast.
    if (!S.threadsLoaded) {
      S.threadsError = e.message;
      renderPanel();
    } else {
      toastError('Could not load threads', e, { key: 'threads' });
    }
    return;
  }
  if (S.diff !== diff) return;
  // A worktree's first list brings back its own filter.
  if (!S.threadsLoaded) S.filter = store.get(filterKey(wt), 'open');
  S.threadsLoaded = true;
  S.threadsError = null;
  S.otherReviews = d.others || [];
  setThreads(d.threads);
}

// --- worktree switch ------------------------------------------------------------

// The worktree was deleted on disk (the server answers 410 for it: api.js
// hands any 410 here, or
// the list says so), or removed from the repo's worktrees (removed: `git
// worktree remove`; the list no longer has it). Its view goes, but the
// page keeps naming it (picker, URL, title) until the user picks another:
// the notice offers the fallback, and Refresh only checks again. Text
// typed and not sent goes to the unsent shelf, not dropped. The threads
// panel says where the threads are; the event stream stops (it would
// only answer 410).
async function worktreeGone(msg, { removed = false } = {}) {
  if (S.gone) {
    setStatus(goneEl); // a load put its 'Loading…' over the notice
    return;
  }
  const name = baseName(S.wt || '') || 'This worktree';
  const what = removed ? `${name} was removed from this repo's worktrees` : `${name} no longer exists on disk`;
  resetView();
  S.gone = { name, what, removed, msg: msg || '' };
  emit('stream', 'close');
  renderCompare();
  renderCommits();
  renderTree();
  renderPanel();
  renderWorktrees();
  emit('drafts', { reveal: true });
  const offer = h('div', { class: 'gone-offer' });
  goneEl = h('div', { class: 'gone' },
    h('div', { title: msg || '' }, `${what}. Its threads stay in the deck archive.`),
    offer);
  setStatus(goneEl);
  try {
    await fetchWorktrees(); // S.wt stays: the user decides
  } catch {
    return;
  }
  renderWorktrees();
  const next = fallbackWt();
  if (next && S.gone) put(offer, h('button', { class: 'btn sm', onclick: () => switchWorktree(next.path) }, `Open ${next.name}`));
}
let goneEl = null;
setOnGone(worktreeGone);
setCommonParams(() => ({ baseRef: S.base }));

// Refresh while the gone notice shows: back on disk reloads it, else a toast.
async function recheckGone() {
  let all;
  try {
    all = await fetchWorktrees();
  } catch (e) {
    toastError('Could not list worktrees', e);
    return;
  }
  if (settleWorktree(all) === 'ok') return switchWorktree(S.wt, { push: false });
  renderWorktrees();
  toast(`${S.gone.name} is still not there`, '', null, { key: 'gone' });
}

// Drop everything that belonged to the old view: the draft, the open
// thread and cursors, hover tints, files, folders, cards, the log, the
// tree filter, the commit anchor; in-flight loads for the old view are
// ignored. Text typed and not sent stays (drafts.js).
function resetView() {
  closeDraft({ keepText: true });
  loadLog.reset();
  refreshDiff.reset();
  loadThreads.reset();
  setHot('mouse', null);
  setHot('key', null);
  S.openThread = S.cursorId = S.stickyThread = null;
  S.stickyTop = false;
  for (const f of S.files) destroyFile(f);
  S.files = [];
  S.byPath = new Map();
  for (const c of S.cards.values()) c.el.remove();
  S.cards.clear();
  S.threads = [];
  S.byId = new Map();
  S.threadsLoaded = false;
  S.otherReviews = [];
  S.threadsError = null;
  S.panelOnly = [];
  S.folders = null;
  S.commonDir = '';
  S.diff = null;
  S.hiddenCount = 0;
  S.inboxClear = false;
  renderViewNote();
  clearUndo();
  S.log = null;
  S.logStale = false;
  S.seen = new Map();
  S.pendingSeen = new Map();
  S.heldSeen = new Map();
  S.viewedRev = 0;
  S.viewEpoch++;
  S.diffError = null;
  shown = null;
  put($('#files'));
  put($('#tree'));
  $('#tree-filter').value = '';
  resetCommitAnchor();
  resetEpoch();
  emit('reset');
  renderPanel();
}

// push: false when history navigation (Back) is what switched. mode null (the
// default: a worktree picked) lands (openView).
export async function switchWorktree(wt, { push = true, mode = null, from = null, to = null } = {}) {
  resetView();
  S.gone = null;
  S.wt = wt;
  S.landing = !mode && S.surface === 'code';
  S.mode = mode || 'worktree';
  S.from = mode ? from : null;
  S.to = mode ? to : null;
  renderWorktrees();
  emit('title');
  writeUrl({ push }); // the old view is gone either way: no going back to it on failure
  emit('worktree');
  emit('stream', 'connect');
  await openView();
}

// Diff against another base (empty: the default). The graph, the diff, the
// threads' pins and the inbox all follow it: the view starts over, as for
// a picked worktree, and the URL keeps the base.
export async function switchBase(ref) {
  const base = (ref || '').trim() || null;
  if (base === S.base) return;
  S.base = base;
  await switchWorktree(S.wt);
}
