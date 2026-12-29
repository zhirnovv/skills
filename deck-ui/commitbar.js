// The commit bar: the diff pane's header. In a commits view the commit is
// the context of everything below, so it shows in full: its subject
// (wrapping, never cut), short sha, author and date, its read state and
// its optional message and rationale. A range lists its commits' subjects;
// the uncommitted node says so; the whole-branch views (Worktree, HEAD)
// name the range. Its nav row moves between commits: ◀ older, the
// position ('3 / 7'), newer ▶, and Next unread → (their keys are in
// their tooltips: data-action, tooltip.js). It
// re-renders on 'graph' (graph.renderCommits: a load, a pick, a mark);
// the page title follows the commit subject.
//
// Wide, the bar sits over the diff pane, outside its scroll. Narrow (the
// page scrolls), the nav row (with a one-line subject once the full head
// has scrolled away) sticks under the page header; --h-cbnav carries its
// height so the diff's sticky heads sit below it.

import { $, h, icon, put, keepFocus } from './dom.js';
import { shortSha, fmtTime } from './fmt.js';
import { renderMarkdown } from './md.js';
import { S, on, emit } from './state.js';
import { toast } from './toast.js';
import { cameFrom } from './trail-model.js';
import { fileTabs, oneFile } from './fileview.js';
import { markNode } from './files.js';
import { positionText, position, around, ALL, HERE } from './commitnav.js';
import { graphNode, reviewOrder, selectedIds, readState, stepTarget, nextUnreadId, pickCommit, olderCommit, newerCommit, goNextUnread, endLabel } from './graph.js';

const W = 'worktree';

const STATE_WORD = {
  read: () => 'read',
  partly: (st) => `${st.k}/${st.n} read`,
  unread: (st) => (st.n === 1 ? 'unread' : `unread · ${st.n} changes`),
  changed: () => 'changed since viewed',
};

// The subject the page title and the nav row carry ('' for none).
function subjectOf(id) {
  if (id === W) return 'Uncommitted changes';
  const n = graphNode(id);
  return n ? n.subject : '';
}

export function pageTitle() {
  const w = S.worktrees.find((x) => x.path === S.wt);
  const name = w ? w.name : '';
  let what = S.commits ? 'Commits' : '';
  if (!S.commits && S.mode === 'commits') {
    const ids = selectedIds();
    what = ids.length > 1 ? `${ids.length} commits` : subjectOf(S.to || S.from);
  }
  return ['Deck', S.artifactTitle || what, name].filter(Boolean).join(' · ');
}

const expanded = new Set();

function stateChip(id) {
  const st = readState(id);
  if (!st || !STATE_WORD[st.state]) return null;
  return h('span', { class: `cb-state gs-${st.state}` }, STATE_WORD[st.state](st));
}

// Marks the whole commit read without opening its files, or takes that back:
// the same marks as x on its timeline row, so u undoes them. None for a
// commit with nothing to mark.
function stampButton(id) {
  const st = id && readState(id);
  if (!st || !STATE_WORD[st.state]) return null;
  const read = st.state === 'read';
  return h('button', { type: 'button', class: 'btn ghost cb-stamp', 'aria-pressed': String(read), 'aria-label': 'Whole commit read',
    'data-action': 'commit.stamp', dataset: { focusKey: 'stamp', tip: read ? 'Mark the whole commit unread' : 'Mark the whole commit read' },
    onclick: () => markNode(id) }, icon('stamp'), h('span', null, read ? 'Read' : 'Stamp'));
}

// S: the commit on screen.
on('stamp', () => {
  const ids = S.mode === 'commits' ? selectedIds() : [];
  if (ids.length === 1) markNode(ids[0]);
  else toast('Open one commit to stamp it', '', null, { key: 'viewed-none' });
});

// Disclosures stay in place when opened. The panels follow the metadata.
function disclosure(id, label, title, content) {
  const panel = h('div', { class: 'cb-detail', id, hidden: !expanded.has(id) }, content);
  const toggle = h('button', {
    class: 'cb-toggle', title, 'aria-controls': id, 'aria-expanded': String(!panel.hidden),
    onclick: () => {
      panel.hidden = !panel.hidden;
      if (panel.hidden) expanded.delete(id);
      else expanded.add(id);
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
    },
  }, label, h('span', { class: 'chev', 'aria-hidden': 'true' }));
  return { toggle, panel };
}

// Use immutable endpoints, including both ends of a shift-picked range.
function discussion(first, last) {
  if (!first || !last || first === W || last === W) return null;
  const range = first !== last;
  const start = range ? first : undefined;
  const threads = S.threads.filter(t => t.scope === 'commit' && t.status === 'open' &&
    t.commit === last && (t.start || undefined) === start);
  const label = range ? 'Discuss range' : 'Discuss commit';
  return h('span', { class: 'cb-discuss' },
    h('button', { class: 'cb-toggle', onclick: () => emit('discuss-commit', { commit: last, start }) },
      icon('comment'), label),
    threads.length ? h('button', { class: 'cb-toggle', onclick: () => emit('show-discussion', threads[0].id),
      title: 'Open discussion' }, icon('chat'), String(threads.length)) : null);
}

function commitHead(id) {
  if (id === W) {
    return [h('h2', { class: 'cb-subj' }, 'Uncommitted changes'),
      h('div', { class: 'cb-meta' }, h('span', { class: 'muted' }, 'in the worktree, not committed yet'), stateChip(id))];
  }
  const n = graphNode(id);
  if (!n) return [h('h2', { class: 'cb-subj' }, endLabel(id)), h('div', { class: 'cb-meta muted' }, 'not on this branch now (amended or rebased)')];
  const message = n.body && disclosure('message-' + id, 'Message', 'Commit message', h('pre', null, n.body));
  const why = n.note && h('div', { class: 'cb-why md', title: 'Git note · refs/notes/deck' }, renderMarkdown(n.note));
  return [h('h2', { class: 'cb-subj' }, n.subject || '(no subject)'),
    h('div', { class: 'cb-meta' },
      h('span', { class: 'cb-author' }, n.author),
      h('span', { title: n.date }, fmtTime(n.date)),
      h('code', { title: n.sha }, shortSha(n.sha)), stateChip(id),
      message?.toggle, discussion(id, id)),
    why, message?.panel];
}

function rangeHead(ids) {
  return [h('h2', { class: 'cb-subj' }, `${ids.length} commits · ${endLabel(ids[0])}..${endLabel(ids[ids.length - 1])}`),
    discussion(S.from, S.to),
    h('ol', { class: 'cb-list' }, ...ids.map((id) => h('li', null,
      h('code', null, id === W ? 'worktree' : shortSha(id)), ' ', h('span', null, subjectOf(id)), ' ', stateChip(id))))];
}

function branchHead() {
  const d = S.diff;
  const n = reviewOrder().filter((id) => id !== W).length;
  const tgt = S.mode === 'head' ? 'HEAD' : 'worktree';
  return [h('h2', { class: 'cb-subj' }, 'All changes'),
    h('div', { class: 'cb-meta muted' }, `${S.baseRef} → ${tgt} · ${n} commit${n === 1 ? '' : 's'}${S.mode !== 'head' ? ', uncommitted changes included' : ''}${d && d.baseFound === false ? ' · base not found: from the root commit' : ''}`)];
}

// The view this one was opened from, or null.
const origin = () => cameFrom(history.state?.from, location.search);

function placeName(o) {
  if (o.name === 'worktree') return S.worktrees.find((w) => w.path === o.wt)?.name || 'Another worktree';
  if (o.name === 'page') return o.page;
  if (o.name === 'branch') return o.did ? 'Overview' : 'Commits';
  if (o.name === 'file') return o.file === './' ? 'Files at the top' : o.file.replace(/^.*\/(?=.)/, '') || 'All files';
  if (o.mode !== 'commits') return 'All changes';
  return o.from === o.to ? subjectOf(o.to) || endLabel(o.to) : `${endLabel(o.from)}..${endLabel(o.to)}`;
}

// Going up to the view you came from is going back: it is as you left it.
function goUp(level) {
  const o = origin();
  if (o && o.name === 'page' && !level) return history.back();
  if (o && o.up && (!level || (o.level === level && (level === 'commits' || o.range)))) history.back();
  else emit('level', level || (S.structure ? 'commits' : 'structure'));
}

// Where you came from, if the path itself doesn't show it.
function came() {
  const o = origin();
  if (!o || o.step) return null;
  const place = placeName(o);
  return h('button', { type: 'button', class: 'cb-from', 'data-action': 'go.back', dataset: { tip: 'Back to ' + [place, o.did].filter(Boolean).join(' · ') }, onclick: () => history.back() },
    icon('left'), h('span', null, place), o.did ? h('b', null, o.did) : null);
}

// The way back, then the way up: each part goes to its level. The last names
// what the code shows; above that, the heading below does.
function path(title) {
  const from = came();
  const up = (label, level) => h('button', { type: 'button', class: 'cb-up', title: label, onclick: () => goUp(level) }, label);
  const at = S.focus;
  const cut = at.replace(/\/$/, '').lastIndexOf('/') + 1;
  return h('nav', { class: 'cb-path', 'aria-label': 'Where you are' }, from,
    h('button', { type: 'button', class: 'cb-up cb-top', onclick: () => goUp('commits') }, S.structure && !from ? icon('left') : null, 'Commits'),
    S.structure ? h('span', { class: 'cb-mini' }, title) : [icon('right'), up(title, 'structure'), icon('right'),
      h('span', { class: 'cb-here', 'aria-current': 'page', title: at || 'All files' },
        at && at !== './' ? [h('span', { class: 'muted' }, at.slice(0, cut)), at.slice(cut)] : at ? 'Files at the top' : 'All files')]);
}

// Above the file list: the commit on screen between the next and the previous.
function renderNearby(order, title, one) {
  const box = $('#nearby');
  const ids = around(order, ...(S.mode === 'commits' ? [S.from, S.to] : [null, null]));
  box.hidden = !ids.length;
  keepFocus(() => put(box, ...ids.map((id) => {
    const here = id === HERE;
    const sha = here ? one : id === ALL ? null : id;
    const text = here ? title : id === ALL ? 'All changes' : subjectOf(id) || endLabel(id);
    return h('button', { type: 'button', class: 'nb-row', 'aria-current': here ? 'true' : null, dataset: { focusKey: 'nearby-' + id },
      // The full name, only where it is cut.
      onpointerover: (e) => { const s = e.currentTarget.lastElementChild; if (s.scrollWidth > s.clientWidth) e.currentTarget.dataset.tip = text; else delete e.currentTarget.dataset.tip; },
      onclick: () => (here ? null : id === ALL ? $('#compare [data-mode=worktree]').click() : pickCommit(id, false)) },
    h('span', { class: 'gdot ' + (sha ? 'gs-' + (readState(sha)?.state || 'unknown') : 'nb-all') + (here ? ' sel' : ''), 'aria-hidden': 'true' }), h('span', null, text));
  })));
}

function renderCommitBar() {
  const bar = $('#commitbar');
  if (!bar) return;
  document.title = pageTitle();
  if (S.commits || S.gone || !S.wt) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const order = reviewOrder();
  const inCommits = S.mode === 'commits';
  const ids = inCommits ? selectedIds() : [];
  const pos = inCommits ? position(order, S.from, S.to) : null;
  const older = stepTarget(-1), newer = stepTarget(1);
  const next = nextUnreadId();
  const one = inCommits && (S.from === S.to || ids.length <= 1) ? S.to || S.from : null;
  const title = one ? subjectOf(one) || endLabel(one) : inCommits ? `${ids.length} commits` : 'All changes';
  renderNearby(order, title, one);
  const nav = h('div', { id: 'cb-nav', class: 'cb-nav' },
    path(title), oneFile() ? fileTabs : null,
    h('span', { class: 'grow' }),
    h('button', { class: 'btn ghost cb-step', type: 'button', disabled: !older || null, onclick: olderCommit, 'data-action': 'commit.older', dataset: { tip: older ? subjectOf(older) || endLabel(older) : 'No older commit' }, 'aria-label': 'Older commit' }, icon('left')),
    h('span', { class: 'cb-pos', title: 'Position in the branch, oldest first' }, pos ? positionText(pos) : order.length ? `all ${order.length}` : ''),
    h('button', { class: 'btn ghost cb-step', type: 'button', disabled: !newer || null, onclick: newerCommit, 'data-action': 'commit.newer', dataset: { tip: newer ? subjectOf(newer) || endLabel(newer) : 'No newer commit' }, 'aria-label': 'Newer commit' }, icon('right')),
    stampButton(one),
    next ? h('button', { class: 'btn ghost cb-next', type: 'button', onclick: goNextUnread, 'data-action': 'commit.nextUnread', dataset: { tip: subjectOf(next) || endLabel(next) } }, 'Next unread', icon('arrow'))
      : order.length ? h('span', { class: 'cb-done muted small' }, '✓ all read') : null);
  // The heading and the reason belong to the change. Its files get the room.
  bar.classList.toggle('compact', !S.structure);
  if (!S.structure) {
    keepFocus(() => put(bar, nav));
    return watchHead();
  }
  let head;
  if (!inCommits) head = branchHead();
  else if (one) head = commitHead(one);
  else if (ids.length) head = rangeHead(ids);
  else head = [h('h2', { class: 'cb-subj' }, `${endLabel(S.from)}..${endLabel(S.to)}`)];
  keepFocus(() => put(bar, nav, h('div', { class: 'cb-head', id: 'cb-head' }, ...head)));
  watchHead();
}

// Narrow: the nav row's one-line subject shows once the full head left
// the screen; its height is --h-cbnav.
let io = null, ro = null;
function watchHead() {
  const head = $('#cb-head'), nav = $('#cb-nav');
  if (!io) {
    // (the band under the page header and the sticky nav row does not count)
    io = new IntersectionObserver((es) => {
      for (const e of es) $('#commitbar').classList.toggle('head-out', !e.isIntersecting && e.boundingClientRect.top < 200);
    }, { rootMargin: '-96px 0px 0px 0px' });
    ro = new ResizeObserver(() => {
      const n = $('#cb-nav');
      const narrow = document.body.classList.contains('narrow');
      document.documentElement.style.setProperty('--h-cbnav', `${narrow && n ? n.offsetHeight : 0}px`);
    });
  }
  io.disconnect();
  ro.disconnect();
  if (head) io.observe(head);
  if (nav) ro.observe(nav);
}

on('graph', renderCommitBar);
on('surface', renderCommitBar);
on('focus', renderCommitBar);
on('trail', renderCommitBar);
on('up', goUp);
// Back a page. One opened by a link, or by going up, has none: up a level.
on('back', () => {
  if (origin()) history.back();
  else if (!S.commits) goUp();
});
on('files', renderCommitBar);
on('threads', renderCommitBar);
on('narrow', () => watchHead());
on('reset', () => { expanded.clear(); });

on('title', () => { document.title = pageTitle(); });
