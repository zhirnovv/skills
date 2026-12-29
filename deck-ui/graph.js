// The same commit graph moves from the center into the left sidebar:
// merge-base..HEAD (/api/graph), with the uncommitted changes on top when
// the worktree is dirty and the base at the bottom. Click a commit to view
// it; shift-click (Shift-Enter) another on the same line of history for a
// range; x marks a commit read. Each row's dot and state text say how much
// of the commit you viewed (review.nodeState). The lanes come from
// graphlayout.js; each row draws its own small SVG, so a row is
// self-contained (in-place updates, any row height). The section scrolls
// on its own and keeps the selected commit in view.
//
// Moving between commits (the commit bar, J / K, ]u) walks the review
// order of commitnav.js: oldest first, the uncommitted changes last.

import { $, h, icon, put, keepFocus, retryBtn, editable, commitRows, setTip } from './dom.js';
import { shortSha } from './fmt.js';
import { S, emit, on } from './state.js';
import { renderMarkdown } from './md.js';
import { toast } from './toast.js';
import { loadDiff, loadLog } from './data.js';
import { layout, orderPair, rangeIds } from './graphlayout.js';
import { commitOrder, stepId, nextUnread, landing } from './commitnav.js';
import { nodeState, nodeDone } from './review.js';
import { K } from './keys/state.js';
import { markNode } from './files.js';

const W = 'worktree';
const LANE_W = 12, PAD = 8, MAX_LANES = 12;
const SVG = 'http://www.w3.org/2000/svg';

// A commit end as the labels write it: 7 characters, or 'worktree'.
export const endLabel = (s) => (s === W ? 'worktree' : shortSha(s));

// The picked commits, as the range line names them:
// one commit, 'from → to', 'uncommitted' (the worktree's own changes) or
// '1a2b3c4 → worktree'.
export function commitLabel() {
  if (S.from === W && S.to === W) return 'uncommitted';
  if (S.from && S.to && S.from !== S.to) return `${endLabel(S.from)} → ${endLabel(S.to)}`;
  if (S.to || S.from) return endLabel(S.to || S.from);
  return 'HEAD commit';
}

// --- the model: rows, ancestry, lanes (per /api/graph payload) ----------------

let model = null; // {log, rows, byId, lay, sig}

function graphModel() {
  const log = S.log;
  if (!log || log.error || !Array.isArray(log.nodes)) return null;
  if (model && model.log === log) return model;
  const rows = [];
  const parent = (p) => (p === log.base ? 'base' : p);
  // HEAD is the base when the branch has no commits of its own.
  if (log.worktree) rows.push({ id: W, parents: log.head ? [parent(log.head)] : [] });
  for (const n of log.nodes) rows.push({ id: n.sha, parents: n.parents.map(parent), node: n });
  if (log.truncated) rows.push({ id: 'more', parents: [] });
  else if (log.base) rows.push({ id: 'base', parents: [] });
  const byId = new Map(rows.map((r) => [r.id, r]));
  // What a rebuild depends on: the rows, their parents and labels.
  const sig = JSON.stringify([log.baseFound, log.hidden, log.base, rows.map((r) => [r.id, r.parents, r.node ? [r.node.refs, !!r.node.note] : null])]);
  model = { log, rows, byId, lay: layout(rows), sig, order: commitOrder(rows) };
  return model;
}

// The graph's node for a sha (its subject, body, author, date), or null.
export function graphNode(id) {
  const m = graphModel();
  const r = m && m.byId.get(id);
  return (r && r.node) || null;
}

// The review order (commitnav.commitOrder), oldest first; [] without a graph.
export function reviewOrder() {
  const m = graphModel();
  return m ? m.order : [];
}

// A node as a toast names it: '1a2b3c4', or 'the uncommitted changes'.
export const nodeLabel = (id) => (id === W ? 'the uncommitted changes' : shortSha(id));

// A node's units (/api/graph): an array, null for a merge deck can't split,
// undefined when the graph has no such row.
export function graphUnits(id) {
  const m = graphModel();
  if (!m) return undefined;
  if (id === W) return m.log.worktree ? m.log.worktree.units : undefined;
  const r = m.byId.get(id);
  return r && r.node ? r.node.units : undefined;
}

const isCommit = (m, id) => !!(m.byId.get(id) || {}).node;

// --- rendering ------------------------------------------------------------------

const STATE_TEXT = {
  read: () => '',
  partly: (st) => `${st.k}/${st.n}`,
  unread: () => '',
  changed: () => 'changed',
  unknown: () => '?',
  empty: () => '',
};

function stateSentence(st) {
  switch (st.state) {
    case 'read': return 'Read: every change in it is viewed';
    case 'partly': return `Partly read: ${st.k} of its ${st.n} changes viewed`;
    case 'changed': return `Changed since viewed: you viewed a change here at another version (${st.k} of ${st.n} viewed as they are now)`;
    case 'unread': return st.n === 1 ? 'Not read yet: 1 change' : `Not read yet: ${st.n} changes`;
    case 'unknown': return "deck can't split this merge into changes";
    default: return 'No changes of its own (a clean merge or an empty commit)';
  }
}

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

// Lane geometry: up to MAX_LANES lanes at LANE_W, more squeezed into
// the same width.
function geometry(lanes) {
  const drawn = Math.min(Math.max(lanes, 1), MAX_LANES);
  const step = lanes > MAX_LANES ? (MAX_LANES * LANE_W) / lanes : LANE_W;
  return { width: PAD * 2 + drawn * LANE_W, x: (col) => PAD + (col + 0.5) * step };
}

function laneSvg(lr, g) {
  const svg = svgEl('svg', { class: 'glane', 'aria-hidden': 'true', viewBox: `0 0 ${g.width} 1`, preserveAspectRatio: 'none', width: g.width, focusable: 'false' });
  for (const s of lr.segs) {
    const x1 = g.x(s.x1), x2 = g.x(s.x2);
    const ym = (s.y1 + s.y2) / 2;
    const d = x1 === x2 ? `M${x1} ${s.y1}L${x2} ${s.y2}` : `M${x1} ${s.y1}C${x1} ${ym} ${x2} ${ym} ${x2} ${s.y2}`;
    svg.appendChild(svgEl('path', { d, 'vector-effect': 'non-scaling-stroke', class: s.stub ? 'stub' : '' }));
  }
  return svg;
}

// The state of a pickable row (a commit, or the uncommitted changes).
function rowState(m, id) {
  const units = id === W ? m.log.worktree.units : m.byId.get(id).node.units;
  return nodeState(units, S.seen);
}

function rowTitle(m, id, st) {
  if (id === W) return `The uncommitted changes (worktree)\n${stateSentence(st)}`;
  const n = m.byId.get(id).node;
  const refs = (n.refs || []).map((ref) => ref.name).join(', ');
  return `${n.subject}\n${n.sha}${refs ? ' · ' + refs : ''}\n${n.author} · ${n.date}\n${stateSentence(st)}`;
}

function rowEl(m, lr, g, sel) {
  const id = lr.id;
  const r = m.byId.get(id);
  const kids = (cls) => [laneSvg(lr, g), h('span', { class: cls, style: `left:${g.x(lr.col)}px` })];
  if (id === 'base') {
    const found = m.log.baseFound !== false;
    return h('div', { class: 'gnode base' + (found ? '' : ' warn'), title: found ? `Branch starts at ${S.baseRef} · ${shortSha(m.log.base)}` : `${S.baseRef} was not found (or shares no history with HEAD): the graph starts at the root commit` },
      ...kids('gdot base'),
      h('span', { class: 'subj' }, found ? S.baseRef : `root: ${S.baseRef} not found`));
  }
  if (id === 'more') {
    return h('div', { class: 'gnode more' }, ...kids('gdot base'),
      h('span', { class: 'subj' }, `${m.log.hidden || 'More'} older commit${m.log.hidden === 1 ? '' : 's'} not shown`));
  }
  const st = rowState(m, id);
  const on = sel.has(id);
  const n = r.node;
  const entry = h('button', {
    type: 'button',
    class: 'gnode' + (id === W ? ' wt' : '') + (on ? ' on' : ''),
    // The selection (the commits the diff shows), for screen readers too.
    'aria-current': on ? 'true' : null,
    'aria-description': stateSentence(st),
    dataset: { sha: id, tip: rowTitle(m, id, st) },
    'data-action': 'graph.pick graph.range graph.read',
    onclick: (e) => pickCommit(id, e.shiftKey, true),
  },
  ...kids(`gdot gs-${st.state}${on ? ' sel' : ''}`),
  h('span', { class: 'g-body' },
    h('span', { class: 'subj' }, n ? n.subject || '(no subject)' : 'Uncommitted changes'),
    h('span', { class: 'history-only g-meta' }, n ? [n.author, historyDate(n.date)] : ['Worktree'],
      h('span', { class: 'g-size' }, n?.merge ? 'Merge' : fileCount(graphUnits(id)))),
    n && n.note ? h('span', { class: 'g-why' }, firstLine(n.note)) : null),
  h('span', { class: `gstate gs-${st.state}` }, STATE_TEXT[st.state](st)),
  n && h('code', { class: 'history-only g-sha' }, shortSha(n.sha)));
  return h('div', { class: 'gentry' }, entry,
    n && h('button', { class: 'history-only g-comment', 'aria-label': 'Discuss ' + shortSha(n.sha),
      title: 'Discuss commit', onclick: () => emit('discuss-commit', { commit: n.sha }) }, icon('comment')));
}

// The reason for a commit in one line: its note's first, without the Markdown.
const firstLine = (note) => renderMarkdown(note).firstElementChild?.textContent || '';

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function historyDate(iso) {
  const d = new Date(iso);
  return h('time', { datetime: iso, title: iso }, isNaN(d) ? '' : dateFormat.format(d));
}

// How many files the whole branch changes, once its diff has been read.
const branchFiles = new Map();
on('files', () => {
  const key = S.wt + '\n' + S.baseRef;
  if (S.diff && S.diff.mode === 'worktree') branchFiles.set(key, fileCount(S.diff.files));
  const n = branchFiles.get(key);
  $('#history-files').textContent = (n ? n + ' · ' : '') + 'the whole branch, uncommitted work included';
});

function fileCount(units) {
  if (!units) return 'Merge';
  return units.length + (units.length === 1 ? ' file' : ' files');
}

// The rows the diff shows the changes of, highlighted.
function selection(m) {
  if (S.mode !== 'commits' || !S.from || !S.to || !m.byId.has(S.from) || !m.byId.has(S.to)) return new Set();
  return rangeIds(m.byId, S.from, S.to);
}

// Rebuilds the list, or, when the graph's rows are unchanged, updates the
// rows' state and selection in place (focus and scroll stay). A focused
// commit keeps focus (by sha: keepFocus). Then the selected row is
// scrolled into the section's view, and 'graph' tells the commit bar and
// the inbox note (their states may have changed). inPlace is accepted
// for the callers that only changed states.
let shownSig = null, wired = false;
export function renderCommits({ selectionOnly = false } = {}) {
  wire();
  const m = graphModel();
  const box = $('#commits-list .grows');
  if (selectionOnly && box && m && m.sig === shownSig) {
    // Moving across a long history changes only the highlighted rows.
    const sel = selection(m);
    for (const b of box.querySelectorAll('button.gnode')) {
      const active = sel.has(b.dataset.sha);
      if (b.classList.contains('on') === active) continue;
      b.classList.toggle('on', active);
      b.querySelector('.gdot').classList.toggle('sel', active);
      if (active) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  } else {
    keepFocus(renderCommitList);
    renderSummary();
    renderDiscussionMarks();
  }
  if (S.commits) {
    filterHistory();
    if (!selectionOnly && !offset && S.mode === 'commits') showSelected();
  }
  emit('graph');
}

// A range has a single marker at its newer endpoint.
function renderDiscussionMarks() {
  const list = $('#commits-list');
  const ids = new Set(S.threads.filter(t => !t.broken && t.scope === 'commit' && t.status === 'open')
    .map(t => t.commit));
  for (const mark of list.querySelectorAll('.g-discussion')) {
    if (!ids.delete(mark.dataset.commit)) mark.remove();
  }
  for (const id of ids) {
    const b = list.querySelector('[data-sha="' + CSS.escape(id) + '"]');
    if (b) b.after(h('button', { class: 'g-discussion', dataset: { commit: id },
      'aria-label': 'Open discussion on ' + shortSha(id), title: 'Open discussion',
      onclick: e => {
        e.stopPropagation();
        const t = S.threads.find(t => t.scope === 'commit' && t.commit === id && t.status === 'open');
        if (t) emit('show-discussion', t.id, !S.commits);
      } }, icon('chat')));
  }
}
on('threads', renderDiscussionMarks);

function renderCommitList() {
  const list = $('#commits-list');
  const note = (...k) => {
    shownSig = null;
    put(list, h('div', { class: 'muted menu-note' }, ...k));
  };
  if (S.gone) return note(`${S.gone.what}.`);
  if (!S.log) return note('Loading commits…');
  if (S.log.error) {
    shownSig = null;
    put(list, h('div', { class: 'menu-note' },
      h('div', { class: 'err' }, `Could not load commits: ${S.log.error}`),
      retryBtn(() => { S.log = null; renderCommits(); loadLog(); })));
    return;
  }
  const m = graphModel();
  const none = !m.log.nodes.length;
  if (none && !m.log.worktree) return note(`No commits since ${S.baseRef}.`);
  const sel = selection(m);
  const box = list.querySelector('.grows');
  if (box && shownSig === m.sig) return updateRows(m, box, sel);
  const g = geometry(m.lay.width);
  const boxScroll = $('#graph-box');
  const top = boxScroll.scrollTop;
  put(list,
    none ? h('div', { class: 'muted small menu-note' }, `No commits since ${S.baseRef}; click the uncommitted changes to view them.`) : null,
    h('div', { class: 'grows', style: `--glanes:${g.width}px` }, ...m.lay.rows.map((lr) => rowEl(m, lr, g, sel))));
  boxScroll.scrollTop = top;
  shownSig = m.sig;
}

function updateRows(m, box, sel) {
  for (const b of box.querySelectorAll('button.gnode')) {
    const id = b.dataset.sha;
    if (!m.byId.has(id)) continue;
    const st = rowState(m, id);
    if (id === W) b.querySelector('.g-size').textContent = fileCount(m.log.worktree.units);
    const on = sel.has(id);
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
    b.setAttribute('aria-description', stateSentence(st));
    setTip(b, rowTitle(m, id, st));
    b.querySelector('.gdot').className = `gdot gs-${st.state}${on ? ' sel' : ''}`;
    const s = b.querySelector('.gstate');
    s.className = `gstate gs-${st.state}`;
    s.textContent = STATE_TEXT[st.state](st);
  }
}

// The section's header: how many commits still have something to read.
function renderSummary() {
  const el = $('#graph-sum');
  if (!el) return;
  const m = graphModel();
  const count = m?.log.nodes.length || 0;
  $('#history-count').textContent = count ? String(count) + (m.log.truncated ? '+' : '') : '';
  $('#history-next').hidden = !nextUnreadId();
  if (!m || !m.order.length) {
    el.textContent = '';
    el.style.removeProperty('--read');
    return;
  }
  const n = m.order.filter(unreadIn(m)).length;
  const all = m.order.length;
  el.textContent = n ? `${n} unread` : 'All read';
  el.title = `${all - n} of ${all} read`;
  el.style.setProperty('--read', (100 * (all - n) / all) + '%');
  el.classList.toggle('done', !n);
}

// The list keeps its scroll while a deeper level shows. A filtered list
// omits graph lines since its neighbours need not be parent and child.
let unreadOnly = false, searchTimer;
let offset = 0;

export function moveGraph() {
  const box = $('#graph-box');
  if (!S.commits) return;
  filterHistory();
  box.scrollTop = offset;
  if (S.layout.win !== 'threads') {
    $('#history-next').hidden = !nextUnreadId();
    const selected = box.querySelector('.gnode.on:not([hidden])');
    selected?.focus({ preventScroll: true });
    // The branch opens at its overview; a commit you come back from is in view.
    if (S.mode === 'commits') showSelected();
  }
}

function filterHistory() {
  clearTimeout(searchTimer);
  const list = $('#commits-list');
  const model = graphModel();
  const q = S.commits ? $('#history-search').value.trim().toLowerCase() : '';
  const filtering = S.commits && (unreadOnly || !!q);
  if (!filtering && !list.classList.contains('filtering')) {
    $('#history-matches').textContent = '';
    return;
  }
  list.classList.toggle('filtering', filtering);
  let matches = 0;
  for (const row of list.querySelectorAll('button.gnode')) {
    const id = row.dataset.sha;
    const hit = !filtering || (model && model.byId.has(id) &&
      (!unreadOnly || !nodeDone(rowState(model, id))) &&
      (!q || row.dataset.tip.toLowerCase().includes(q) ||
        graphUnits(id)?.some(f => [f.path, f.oldPath].some(p => p?.toLowerCase().includes(q)))));
    row.hidden = !hit;
    row.parentElement.hidden = !hit;
    if (hit) matches++;
  }
  $('#history-matches').textContent = !filtering ? '' :
    matches ? matches + (matches === 1 ? ' result' : ' results') : 'No matching commits';
}

function historyControls() {
  const box = $('#graph-box');
  const search = $('#history-search');
  box.addEventListener('scroll', () => { if (S.commits) offset = box.scrollTop; });
  const filter = unread => {
    unreadOnly = unread;
    $('#history-all').setAttribute('aria-pressed', String(!unread));
    $('#history-unread').setAttribute('aria-pressed', String(unread));
    filterHistory();
    box.scrollTop = 0;
  };
  on('reset', () => {
    search.value = '';
    offset = 0;
    filter(false);
  });
  $('#history-all').onclick = () => filter(false);
  $('#history-unread').onclick = () => filter(true);
  $('#history-next').onclick = goNextUnread;
  $('#history-branch').onclick = () => {
    S.mode = 'worktree';
    S.from = S.to = null;
    emit('drill-commit');
    loadDiff({ push: true });
  };
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => filter(unreadOnly), 90);
  };
  document.addEventListener('keydown', e => {
    if (!S.commits || S.layout.win === 'threads' || e.defaultPrevented || e.ctrlKey || e.metaKey ||
        e.altKey || e.isComposing || K.pending.length || K.help || document.querySelector('dialog[open], :popover-open')) return;
    if (e.target === search && ['Enter', 'Escape'].includes(e.key)) {
      e.preventDefault();
      if (e.key === 'Escape') search.value = '';
      filter(unreadOnly);
      search.blur();
      box.querySelector('button.gnode:not([hidden])')?.focus();
    } else if (!editable(e.target) && !e.target.closest('#right, select')) {
      if (e.key === '/') {
        e.preventDefault();
        search.focus();
      }
    }
  });
}

// The selected row (the newer end of a range) scrolled into the section's
// own view; nothing else scrolls (not the page in the stacked layout).
function showSelected() {
  const list = $('#commits-list');
  const box = $('#graph-box') || list;
  const rows = [...list.querySelectorAll('button.gnode.on:not([hidden])')];
  if (!rows.length) return;
  const b = rows[0], r = b.getBoundingClientRect(), v = box.getBoundingClientRect();
  const head = box.querySelector('.ghead');
  const top = v.top + (head ? head.offsetHeight : 0);
  if (r.top < top || r.bottom > v.bottom) {
    // On a long jump keep both neighbours in sight. Never move a visible pick.
    box.scrollTop += (r.top + r.bottom - top - v.bottom) / 2;
  }
}

// Keys on a focused row: x marks it; Esc gives the keys back to the diff
// (moving and opening are keys/branch.js').
function wire() {
  if (wired) return;
  wired = true;
  historyControls();
  $('#commits-list').addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const b = e.target.closest && e.target.closest('button.gnode');
    if (!b) return;
    if (K.pending.length || K.count) return;
    if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      pickCommit(b.dataset.sha, true, true);
    } else if (e.key === 'c' && b.dataset.sha !== W) {
      e.preventDefault();
      e.stopPropagation();
      emit('discuss-commit', { commit: b.dataset.sha });
    } else if (e.key === 'x') {
      e.preventDefault();
      e.stopPropagation();
      markNode(b.dataset.sha);
    } else if (e.key === 'Escape' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      b.blur();
      emit('set-win', 'diff');
    }
  });
}

// C: focus the selected commit (else the first) in the graph; j / k
// walk it, Enter views one, Shift-Enter a range, x marks, Esc leaves.
export function focusGraph() {
  if (!S.commits) emit('level', 'commits');
  if (S.logStale) loadLog();
  const list = $('#commits-list');
  const items = commitRows();
  const b = items.find((x) => x.classList.contains('on')) || items[0];
  if (!b) return toast(S.log && S.log.error ? `Could not load commits: ${S.log.error}` : 'No commits to pick.');
  b.focus({ preventScroll: true });
  showSelected();
}

// --- picking --------------------------------------------------------------------

// The first click of a shift-click range, by id (a sha or 'worktree'): a
// graph refresh moves rows, never the id. It counts only while it is an
// end of the selection on screen (anchor()).
let anchorSha = null;
// A new worktree's graph has other commits; the old anchor means nothing there.
export function resetCommitAnchor() {
  anchorSha = null;
}

// The anchor a shift-click extends from: in commits mode, the clicked
// commit while it is still an end of the shown selection, else the
// selection's newer end (a Back, a reload, a K step); outside
// commits mode none (nothing is selected).
function anchor(m) {
  if (S.mode !== 'commits') return null;
  const has = (id) => !!id && m.byId.has(id) && (id === W || isCommit(m, id));
  if (has(anchorSha) && (anchorSha === S.from || anchorSha === S.to)) return anchorSha;
  return has(S.to) ? S.to : has(S.from) ? S.from : null;
}

// After a load in commits mode the anchor follows the selection the URL
// restored (anchor()).
export function seedCommitAnchor() {
  const m = graphModel();
  if (m) anchorSha = anchor(m);
}

// A click picks one commit (or the uncommitted changes); a shift-click
// with an anchor picks the range between them, older..newer. Two commits
// on different lines of history (neither contains the other) make no
// range: the toast says so and the anchor stays. (A cut graph still has
// every commit between two it shows: git log -n keeps a commit's
// descendants, so orderPair is exact there too.)
export function pickCommit(id, range, drill = false) {
  const m = graphModel();
  if (!m || !m.byId.has(id)) return;
  const a = range ? anchor(m) : null;
  if (a && a !== id) {
    const pair = orderPair(m.byId, a, id);
    if (!pair) {
      toast(`${endLabel(a)} and ${endLabel(id)} are on different lines of history; shift-click a commit above or below ${endLabel(a)} on its line`, '', null, { key: 'range' });
      return;
    }
    anchorSha = a;
    S.from = pair.from;
    S.to = pair.to;
  } else {
    anchorSha = id; // no anchor: a single pick
    S.from = S.to = id;
  }
  S.mode = 'commits';
  if (S.commits || (drill && !S.structure)) emit('drill-commit');
  if (S.structure) $('#st-list').focus({ preventScroll: true });
  loadDiff({ push: true }); // re-renders the list
}

// --- moving: the commit bar, J / K, ]u / [u -----------------------------------------

// No graph to step through: why, as a toast. Else the model.
function steppable() {
  if (S.gone) return toast(`${S.gone.what}: pick another worktree to compare.`), null;
  const m = graphModel();
  if (!m) return toast(S.log && S.log.error ? `Could not load commits: ${S.log.error}` : 'Commits are still loading.'), null;
  if (!m.order.length) return toast(`No commits since ${S.baseRef}.`), null;
  return m;
}

const ends = () => (S.mode === 'commits' ? [S.from, S.to] : [null, null]);

// Whether a node (a commit, 'worktree') still has something to read.
function unreadIn(m) {
  return (id) => !nodeDone(rowState(m, id));
}

// The id one step older (dir -1) or newer (1), as the commit bar's
// buttons offer it; null when there is none (or no graph).
export function stepTarget(dir) {
  const m = graphModel();
  return m ? stepId(m.order, ...ends(), dir) : null;
}

// J / ◀: one commit older. Outside a commits view: the newest node.
export function olderCommit() {
  const m = steppable();
  if (!m) return;
  const id = stepId(m.order, ...ends(), -1);
  return id ? pickCommit(id, false) : toast('This is the oldest commit', '', null, { key: 'step' });
}

// L / ▶: one commit newer (the uncommitted changes last).
export function newerCommit() {
  const m = steppable();
  if (!m) return;
  const id = stepId(m.order, ...ends(), 1);
  return id ? pickCommit(id, false) : toast(S.mode === 'commits' ? 'This is the newest' : 'Pick a commit first (H, or Next unread)', '', null, { key: 'step' });
}

// The next node, older to newer, with something to read after the view
// (wrapping round); outside a commits view the oldest. null when none.
export function nextUnreadId() {
  const m = graphModel();
  return m ? nextUnread(m.order, unreadIn(m), ...ends()) : null;
}

// ]u / Next unread ▸.
export function goNextUnread() {
  const m = steppable();
  if (!m) return;
  const id = nextUnread(m.order, unreadIn(m), ...ends());
  if (id) return pickCommit(id, false);
  const here = S.mode === 'commits' && unreadIn(m)(S.to);
  toast(here ? 'No other commit has anything to read' : 'All commits reviewed', 'ok', null, { key: 'step' });
}

// [u: the previous node with something to read (newer to older, wrapping).
export function goPrevUnread() {
  const m = steppable();
  if (!m) return;
  const rev = [...m.order].reverse();
  const [a, b] = ends();
  const id = nextUnread(rev, unreadIn(m), b, a);
  return id ? pickCommit(id, false) : toast('All commits reviewed', 'ok', null, { key: 'step' });
}

// The view a page lands on when its URL names none (data.land): the oldest
// node with something to read, or null (the Worktree view).
export function landingId() {
  const m = graphModel();
  return m ? landing(m.order, unreadIn(m)) : null;
}

// The rows the view shows, in review order (oldest first); [] outside a
// commits view or without a graph.
export function selectedIds() {
  const m = graphModel();
  if (!m) return [];
  const sel = selection(m);
  return m.order.filter((id) => sel.has(id));
}

// A node's read state (review.nodeState), or null without one.
export function readState(id) {
  const m = graphModel();
  return m && (id === W ? m.log.worktree : isCommit(m, id)) ? rowState(m, id) : null;
}
