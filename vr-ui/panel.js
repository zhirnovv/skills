// The threads panel: filters, the unpinned box, one row per thread, the
// open thread's card inside its row block, and the footer buttons.
//
// Rows are reconciled, not rebuilt: each thread keeps one .thread block
// (its row button, plus its card while open). A row is rebuilt only when
// what it shows changed, and blocks move only when the order changed, so a
// focused reply box, an open menu and the pointer's hover survive live
// updates.

import { $, h, put, keepFocus, retryBtn, scrollIntoPaneY } from './dom.js';
import { locText, plainText } from './fmt.js';
import { S, store, emit, on, filterKey } from './state.js';
import { FILTERS, whyPinsHeld, visibleThreads, inFilter, isUnpinned, pinOf, toTriage, changedToVerify, toClear, whyNot, fileOfThread, threadLoc, activeJob, saidComments } from './model.js';
import { badge, stateBadge, pinBadge, pinCountBadge, elsewhereBadge, authorLabel } from './chips.js';
import { Card } from './card.js';
import { cardCtx, UPDATE, CLEAR, SEND, VERIFY, bindAction, busy } from './actions.js';
import { placeThreads } from './files.js';
import { loadThreads } from './data.js';
import { shelve, unsentTexts } from './unsent.js';
import { renderTree } from './tree.js';
import { hot, setHot, paintRanges, showCode } from './ranges.js';

export function setThreads(list) {
  const before = visibleThreads(S);
  const oldIdx = before.findIndex((t) => t.id === S.cursorId);
  S.threads = list;
  S.byId = new Map(list.map((t) => [t.id, t]));
  // A new list never takes the open thread away: resolved from the CLI, by
  // a Claude run (Fix, Answer, Verify) or in another tab, it stays where it
  // is, marked 'outside filter', with its reply text, focus and run
  // result, until you move on (as after your own resolve, cardCtx.act).
  const open = S.openThread;
  if (open && S.byId.has(open) && S.stickyThread !== open && before.some((t) => t.id === open)) {
    S.stickyThread = open;
    S.stickyTop = false;
  }
  if (S.stickyThread && !S.byId.has(S.stickyThread)) S.stickyThread = null;
  for (const th of list) card(th.id).update(th);
  // A thread that left the list (a checkout, its file deleted) takes its
  // card; a reply typed in it goes to the unsent shelf.
  const leaving = [...S.cards.keys()].filter((tid) => !S.byId.has(tid));
  shelve(unsentTexts({ draft: false, cards: leaving }).map((u) => ({ ...u, why: `${u.tid} left this worktree's thread list` })));
  for (const tid of leaving) {
    S.cards.get(tid).el.remove();
    S.cards.delete(tid);
  }
  placeThreads();
  reconcileSelection(oldIdx);
  renderPanel();
  renderTree();
  emit('threads');
}

// After the list changed under them: the cursor stays on its thread, or
// moves to the neighbour at its old index when that thread left the list;
// an open thread that left the list (deleted, or the filter changed)
// closes.
function reconcileSelection(oldIdx) {
  const list = visibleThreads(S);
  if (S.cursorId && !list.some((t) => t.id === S.cursorId)) {
    S.cursorId = list.length && oldIdx >= 0 ? list[Math.min(oldIdx, list.length - 1)].id : null;
  }
  const open = S.openThread;
  if (open && !list.some((t) => t.id === open)) {
    S.openThread = null;
    const t = S.byId.get(open);
    const f = t && fileOfThread(S, t);
    if (f) paintRanges(f);
  }
}

// The card registry: one Card per thread id, updated in place.
export function card(tid) {
  let c = S.cards.get(tid);
  if (!c) {
    c = new Card(tid, cardCtx);
    S.cards.set(tid, c);
  }
  return c;
}

// persist: false switches the filter for this view only (not saved). The
// setting is the worktree's own (state.filterKey; data.fetchThreads reads
// it back with the worktree's first list).
export function setFilter(k, { persist = true } = {}) {
  const before = visibleThreads(S);
  const oldIdx = before.findIndex((t) => t.id === S.cursorId);
  S.filter = k;
  S.stickyThread = null;
  if (persist) store.set(filterKey(S.wt), k);
  reconcileSelection(oldIdx);
  renderPanel();
}

// The filter buttons are built once and updated in place: renderPanel can
// run between a button's mousedown and mouseup (entering the threads
// window sets the cursor), and a rebuilt button would never get the click.
function renderFilters() {
  const box = $('#filters');
  box.hidden = false; // hidden until built (initPanel): an empty group draws a dot
  if (box.children.length !== FILTERS.length) {
    put(box, ...FILTERS.map(([k, label]) => h('button', {
      type: 'button', dataset: { k },
      onclick: () => setFilter(k),
    }, label, h('span', { class: 'n' }))));
  }
  FILTERS.forEach(([k, , fn], i) => {
    const b = box.children[i];
    b.classList.toggle('on', S.filter === k);
    b.setAttribute('aria-pressed', String(S.filter === k));
    // No counts before the first list: 0 would be a claim.
    const n = S.threads.filter(fn).length;
    const txt = S.threadsLoaded ? String(n) : '';
    if (b.lastChild.textContent !== txt) b.lastChild.textContent = txt;
    // Unpinned shows only while there are some (or it is the filter): the
    // row of filters then fits a narrow panel.
    b.hidden = k === 'unpinned' && !n && S.filter !== k;
  });
}

// tid -> {wrap, row, key}
const rows = new Map();
let emptyEl = null;

export function renderPanel() {
  keepFocus(renderPanelNow);
}

// What the list says when it shows no rows: still loading, the first
// load failed (with a retry), nothing under the filter, or no threads.
function emptyText() {
  if (S.gone) return [`${S.gone.what}. Its threads stay in the vr archive.`];
  if (S.threadsError && !S.threadsLoaded) {
    return [h('span', { class: 'err' }, `Could not load threads: ${S.threadsError}`), ' ',
      retryBtn(() => { S.threadsError = null; renderPanel(); loadThreads(); })];
  }
  if (!S.threadsLoaded) return ['Loading threads…'];
  if (S.threads.length) {
    return ['No threads under this filter (f changes it). ',
      h('button', { class: 'btn sm', onclick: () => setFilter('all') }, `Show all ${S.threads.length}`)];
  }
  // Threads are kept per branch: after a checkout, say where they went.
  const other = S.otherReviews.slice().sort((a, b) => b.threads - a.threads)[0];
  if (other) {
    const n = S.otherReviews.length - 1;
    const more = n ? ` (and ${n} other branch${n === 1 ? '' : 'es'})` : '';
    return [`This branch has no threads. ${other.branch} has ${other.threads}${more}: check it out to continue that review.`];
  }
  if (S.diff && !S.diff.files.length) return ['No threads yet. Threads start from lines of a diff, and this view has no changes.'];
  return ['No threads yet. Select lines in the diff (drag on the line numbers, or the + in the gutter) to comment.'];
}

function renderPanelNow() {
  renderFilters();
  renderAttention();
  renderNote();
  const list = visibleThreads(S);
  const ul = $('#convs');
  const want = new Set(list.map((t) => t.id));
  for (const [tid, r] of rows) {
    if (!want.has(tid)) {
      r.wrap.remove();
      rows.delete(tid);
    }
  }
  if (!list.length) {
    if (!emptyEl) emptyEl = h('div', { class: 'muted pad' });
    put(emptyEl, ...emptyText());
    if (emptyEl.parentNode !== ul) put(ul, emptyEl);
  } else {
    if (emptyEl) emptyEl.remove();
    // The cursor row is the list's one Tab stop (a roving tabindex, as in
    // the tree), the first row when the cursor is not in the list; focus
    // on a row follows the cursor (j/k).
    const stop = list.some((t) => t.id === S.cursorId) ? S.cursorId : list[0].id;
    let prev = null;
    for (const th of list) {
      const r = threadBlock(th);
      r.row.tabIndex = th.id === stop ? 0 : -1;
      // Move only what is out of place.
      const at = prev ? prev.nextSibling : ul.firstChild;
      if (at !== r.wrap) ul.insertBefore(r.wrap, at);
      prev = r.wrap;
    }
    const ae = document.activeElement;
    if (ae && ae.matches && ae.matches('#convs .crow') && ae.dataset.tid !== stop) rows.get(stop).row.focus({ preventScroll: true });
  }
  // The pointer's thread may have gone (re-list): drop its tint.
  if (hot.mouse && !(rows.get(hot.mouse) && rows.get(hot.mouse).wrap.isConnected)) setHot('mouse', null);
  renderFooter();
}

// What a row shows; the row is rebuilt only when this changes.
function rowKey(th) {
  const said = saidComments(th);
  const job = activeJob(S, th.id);
  const c = S.cards.get(th.id);
  return JSON.stringify([
    th.status, th.waitingOn, th.sent, th.broken, said.map((c) => c.author), said.length && said[said.length - 1].body,
    said[0] && said[0].body, pinOf(th), th.pin && th.pin.why, th.resolution, th.anchor && th.anchor.lines,
    th.anchor && th.anchor.path, job ? `${job.mode || ''} ${job.state}` : null, c && c.place, !inFilter(S, th),
  ]);
}

function threadBlock(th) {
  let r = rows.get(th.id);
  const key = rowKey(th);
  if (!r) {
    r = { wrap: h('div', { class: 'thread', dataset: { tid: th.id } }), row: null, key: null };
    rows.set(th.id, r);
  }
  if (r.key !== key) {
    const row = panelRow(th);
    // A focused row's replacement takes its focus (renderPanel's keepFocus).
    if (r.row) r.row.replaceWith(row);
    else r.wrap.prepend(row);
    r.row = row;
    r.key = key;
  }
  const open = th.id === S.openThread;
  r.wrap.classList.toggle('open', open);
  r.row.classList.toggle('open', open);
  r.row.classList.toggle('cur', th.id === S.cursorId);
  r.row.setAttribute('aria-expanded', open ? 'true' : 'false');
  const c = card(th.id);
  if (open) {
    if (c.el.parentNode !== r.wrap || r.row.nextSibling !== c.el) r.row.after(c.el);
  } else if (c.el.parentNode === r.wrap) {
    c.el.remove();
  }
  return r;
}

// The send / verify buttons under the list; the footer hides when both do.
const VERIFY_TITLE = 'Ask Claude, one thread at a time, whether the new code addresses each outdated open thread; it resolves the ones that are done (Space a)';
function renderFooter() {
  const n = S.threads.filter((t) => !whyNot(t, 'send')).length;
  const sb = bindAction($('#send-open'), SEND, '');
  sb.hidden = !n;
  sb.textContent = `Send ${n} to Claude`;
  const vn = changedToVerify(S).length;
  const vb = bindAction($('#verify-changed'), VERIFY, VERIFY_TITLE);
  vb.hidden = !vn;
  vb.textContent = `Verify ${vn} changed with Claude`;
  $('.pfoot').hidden = sb.hidden && vb.hidden;
}

// The unpinned box is rebuilt only when what it shows changed (attKey),
// for the reason renderFilters updates in place: renderPanel runs between
// a button's mousedown and mouseup (entering the threads window), and a
// rebuilt button would never get the click.
let attKey = null;
function renderAttention() {
  const box = $('#attention');
  const un = S.threads.filter(isUnpinned);
  const n = (p) => un.filter((t) => pinOf(t) === p).length;
  const auto = un.filter((t) => pinOf(t) === 'orphan' && t.pin.repinTo).length;
  const tri = un.length ? toTriage(S).length : 0;
  const lost = toClear(S).length;
  // Mid-rebase or mid-merge the states are provisional: the box still
  // counts them, but Update and Clear wait (the note above it says why).
  const held = whyPinsHeld(S);
  const key = JSON.stringify([un.length, n('orphan'), n('outdated'), n('lost'), auto, tri, lost, S.filter === 'unpinned', busy('update'), busy('clear'), held]);
  if (key === attKey) return;
  attKey = key;
  box.hidden = !un.length;
  if (!un.length) {
    put(box);
    return;
  }
  put(box,
    h('div', { class: 'att-h' },
      h('span', { class: 'att-sum' },
        h('b', null, `${un.length} unpinned`),
        ...['orphan', 'outdated', 'lost'].map((p) => (n(p) ? pinCountBadge(p, n(p)) : null))),
      S.filter !== 'unpinned' ? h('button', { class: 'btn sm ghost', title: 'Show only the unpinned threads', onclick: () => setFilter('unpinned') }, 'Show') : null),
    h('div', { class: 'att-b' },
      auto || tri ? bindAction(h('button', { class: 'btn sm primary wrap', onclick: UPDATE.run },
        `Update${auto ? ` · repin ${auto}` : ''}${tri ? ` · ask Claude about ${tri}` : ''}`), UPDATE,
      'Repin orphans whose code is (nearly) unchanged, then ask Claude about each other orphan or lost thread: repin it, discard it, or leave it to you (Space u)') : null,
      lost ? bindAction(h('button', { class: 'btn sm', onclick: CLEAR.run }, `Clear ${lost} lost`), CLEAR,
        'Resolve every lost thread as discarded (reopen brings one back)') : null));
}

// A line over the list about the whole worktree: a rebase or merge
// stopped half way (what it means for the pins and the diff), or the
// diff failed to load so the threads can't be placed in code (the diff
// pane has the error and a Retry).
function renderNote() {
  const note = $('#panel-note');
  const rs = S.diff && S.diff.repoState;
  let text = '';
  if (rs) {
    text = `${whyPinsHeld(S).slice(0, -1)}, so Update, Clear and Verify wait.`;
    if (rs.op === 'merge') text += ' Files the merge brings in show as changes of this branch until it is committed.';
  } else if (S.diffError && !S.diff && S.threadsLoaded && S.threads.length) {
    text = 'The diff did not load, so these threads are not placed in the code.';
  }
  if (note.textContent !== text) note.textContent = text;
  note.classList.toggle('warn', !!rs);
  note.hidden = !text;
}

// A click on a row toggles its thread, judged against the open thread at
// click time.
function toggleRow(tid) {
  S.cursorId = tid;
  openThread(tid === S.openThread ? null : tid);
}

// One row: state dot, id, location, comment count, then at most two
// badges (the turn or resolution, or while a job is queued or running on
// it 'Claude queued' / 'Claude running'; then the pin state or 'not in
// this diff'); the title on line 2, the last reply on line 3. While
// the thread is open only line 1 shows, as the head of its card.
function panelRow(th) {
  const outside = !inFilter(S, th)
    ? h('span', { class: 'crow-note', title: 'Not under the current filter; shown because you opened or acted on it' }, 'outside filter')
    : null;
  // The row's name is its line 1 (id, where, count, badges); the comment
  // text under it is its description, so a screen reader hears the short
  // part first and the rest only on request.
  const tip = `crow-d-${th.id}`;
  if (th.broken) {
    const lead = stateBadge(th);
    return h('button', {
      class: 'crow broken', dataset: { tid: th.id }, onclick: () => toggleRow(th.id),
      'aria-label': rowName([th.id, lead, outside]), 'aria-describedby': tip,
    },
    h('div', { class: 'crow-h' }, h('span', { class: 'crow-id' }, h('span', { class: 'sdot sdot-broken' }), h('span', { class: 'tid' }, th.id), outside), h('span', { class: 'crow-badges' }, lead)),
    h('div', { class: 'crow-b', id: tip }, th.error || th.file));
  }
  const loc = threadLoc(th);
  const said = saidComments(th);
  const first = said[0] || {};
  const last = said.length > 1 ? said[said.length - 1] : null;
  const c = S.cards.get(th.id);
  const job = activeJob(S, th.id);
  const jobWord = job && (job.state === 'running' ? 'running' : 'queued');
  const lead = jobWord
    ? badge(`Claude ${jobWord}`, 'claude', { outline: jobWord === 'queued', title: `claude ${job.mode || 'answer'} job ${jobWord}` })
    : stateBadge(th);
  const second = (th.status === 'open' && pinBadge(th))
    || (c && c.place === 'panel' ? elsewhereBadge(th) : null);
  const dot = th.status !== 'open' ? 'sdot-done' : th.waitingOn === 'user' ? 'sdot-me' : 'sdot-claude';
  const where = locText(loc, { full: true, old: true });
  return h('button', {
    class: 'crow' + (th.status === 'resolved' ? ' resolved' : ''),
    dataset: { tid: th.id },
    onclick: () => toggleRow(th.id),
    'aria-label': rowName([th.id, where, said.length > 1 ? `${said.length} comments` : null, lead, second, outside]),
    'aria-describedby': last ? `${tip}-t ${tip}-b` : `${tip}-t`,
  },
  // Two parts that wrap as wholes: the id part (dot, id, location, count)
  // never wraps inside itself, and the badges go to a line of their own
  // when both don't fit, so the location keeps its room.
  h('div', { class: 'crow-h' },
    h('span', { class: 'crow-id' },
      h('span', { class: 'sdot ' + dot }),
      h('span', { class: 'tid' }, th.id),
      h('span', { class: 'loc', title: where }, locText(loc, { old: true })),
      said.length > 1 ? h('span', { class: 'crow-n', title: `${said.length} comments` }, `· ${said.length}`) : null,
      outside),
    h('span', { class: 'crow-badges' }, lead, second)),
  h('div', { class: 'crow-t', id: `${tip}-t`, title: plainText(first.body || '', 600) }, plainText(first.body || '', 240)),
  last ? h('div', { class: 'crow-b', id: `${tip}-b` }, authorLabel(last.author), ': ', plainText(last.body, 140)) : null);
}

// A row's accessible name from its parts (text, or elements read as their
// text), comma-separated.
function rowName(parts) {
  return parts.map((p) => (p && typeof p === 'object' ? p.textContent : p)).filter(Boolean).join(', ');
}

// Open a thread in the panel (null closes it) and, unless code is false,
// scroll the diff to its lines. A thread outside the filter shows first in
// the list, marked 'outside filter'; the filter itself never changes.
export function openThread(tid, { code = true } = {}) {
  const was = S.openThread;
  tid = tid || null;
  const oldIdx = visibleThreads(S).findIndex((t) => t.id === S.cursorId);
  S.openThread = tid;
  // Moving on releases the thread kept in view.
  if (S.stickyThread && S.stickyThread !== tid) S.stickyThread = null;
  if (tid && !visibleThreads(S).some((t) => t.id === tid)) {
    S.stickyThread = tid;
    S.stickyTop = true;
  }
  if (tid) S.cursorId = tid;
  else reconcileSelection(oldIdx);
  renderPanel();
  for (const id of new Set([was, tid])) {
    const t = id && S.byId.get(id);
    const f = t && fileOfThread(S, t);
    if (f) paintRanges(f);
  }
  if (!tid) {
    emit('open-thread', null);
    return;
  }
  if (S.cards.has(tid)) {
    // Its block (row and card, with its border) at the top of the panel,
    // just under the sticky header.
    requestAnimationFrame(() => {
      const r = rows.get(tid);
      if (r && r.wrap.isConnected) revealInPanel(r.wrap, 'start');
    });
  }
  if (code) showCode(tid);
  // After showCode: its 'file-cursor' moves the diff cursor into the file
  // first, then the key layer puts it on the thread's line.
  emit('open-thread', tid);
}

// The sticky header's height, kept as the panel's scroll-padding-top, so
// both native scrolling (focus, Tab) and revealInPanel stop below it.
function headInset() {
  return parseFloat(getComputedStyle($('#right')).scrollPaddingTop) || 0;
}

// The sticky footer (Send / Verify) covers the panel's bottom while shown
// (the stacked layout makes it static).
function footInset() {
  const foot = $('.pfoot');
  return foot.hidden || getComputedStyle(foot).position !== 'sticky' ? 0 : foot.offsetHeight;
}

// Scroll the threads panel only, so el shows between the sticky header
// and footer (block: 'nearest' or 'start', see dom.scrollIntoPaneY).
export function revealInPanel(el, block = 'nearest') {
  scrollIntoPaneY($('#right'), el, block, 'auto', { top: headInset(), bottom: footInset() + 8, margin: 8 });
}

// Across a change of the panes' geometry (a maximize, a pane shown or
// hidden) rows rewrap to the new width: the thread at the top of the panel
// (the open one when it is on screen) keeps its place under the header.
let anchor = null; // {el, top}
function topBlock() {
  const right = $('#right');
  const r = right.getBoundingClientRect();
  if (!r.height || right.scrollHeight <= right.clientHeight) return null;
  const line = r.top + headInset();
  const open = rows.get(S.openThread);
  const onScreen = (el) => { const b = el.getBoundingClientRect(); return b.bottom > line && b.top < r.bottom; };
  if (open && open.wrap.isConnected && onScreen(open.wrap)) return open.wrap;
  return [...$('#convs').children].find(onScreen) || null;
}

// Called once from main(): one delegated hover for every row and card, so
// the tint follows the pointer even as rows are rebuilt under it.
export function initPanel() {
  $('#filters').hidden = true; // until renderFilters builds its buttons
  const right = $('#right'), head = right.querySelector('.rhead');
  new ResizeObserver(() => { right.style.scrollPaddingTop = `${head.offsetHeight}px`; }).observe(head);
  const convs = $('#convs');
  convs.addEventListener('pointerover', (e) => {
    const el = e.target.closest && e.target.closest('[data-tid]');
    setHot('mouse', el ? el.dataset.tid : null);
  });
  convs.addEventListener('pointerout', (e) => {
    if (!e.relatedTarget || !convs.contains(e.relatedTarget)) setHot('mouse', null);
  });
  // Measured from the header's bottom: the header itself rewraps too.
  const below = (el) => el.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
  on('layout-will-change', () => {
    const el = topBlock();
    anchor = el ? { el, top: below(el) } : null;
  });
  on('layout-changed', () => {
    const a = anchor;
    anchor = null;
    if (a && a.el.isConnected && right.clientHeight) right.scrollTop += below(a.el) - a.top;
  });
  // Lines picked in the diff (the draft) are what Repin to selection uses.
  on('draft', () => {
    for (const c of S.cards.values()) if (c.th) c.updatePick();
  });
  // Worktree switch: the old rows go with the old threads.
  on('reset', () => {
    rows.clear();
    put(convs);
    emptyEl = null;
  });
}
