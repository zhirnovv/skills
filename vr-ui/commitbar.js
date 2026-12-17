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

import { $, h, icon, put } from './dom.js';
import { shortSha, fmtTime } from './fmt.js';
import { renderMarkdown } from './md.js';
import { S, on } from './state.js';
import { positionText, position } from './commitnav.js';
import { graphNode, reviewOrder, selectedIds, readState, stepTarget, nextUnreadId, olderCommit, newerCommit, goNextUnread, endLabel } from './graph.js';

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
  let what = '';
  if (S.mode === 'commits') {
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

function commitHead(id) {
  if (id === W) {
    return [h('h2', { class: 'cb-subj' }, 'Uncommitted changes'),
      h('div', { class: 'cb-meta' }, h('span', { class: 'muted' }, 'in the worktree, not committed yet'), stateChip(id))];
  }
  const n = graphNode(id);
  if (!n) return [h('h2', { class: 'cb-subj' }, endLabel(id)), h('div', { class: 'cb-meta muted' }, 'not on this branch now (amended or rebased)')];
  const message = n.body && disclosure('message-' + id, 'Message', 'Commit message', h('pre', null, n.body));
  const why = n.note && disclosure('why-' + id, 'Why?', 'Git note · refs/notes/vr',
    h('div', { class: 'md' }, renderMarkdown(n.note)));
  return [h('h2', { class: 'cb-subj' }, n.subject || '(no subject)'),
    h('div', { class: 'cb-meta' },
      h('span', { class: 'cb-author' }, n.author),
      h('span', { title: n.date }, fmtTime(n.date)),
      h('code', { title: n.sha }, shortSha(n.sha)), stateChip(id),
      message?.toggle, why?.toggle),
    message?.panel, why?.panel];
}

function rangeHead(ids) {
  return [h('h2', { class: 'cb-subj' }, `${ids.length} commits · ${endLabel(ids[0])}..${endLabel(ids[ids.length - 1])}`),
    h('ol', { class: 'cb-list' }, ...ids.map((id) => h('li', null,
      h('code', null, id === W ? 'worktree' : shortSha(id)), ' ', h('span', null, subjectOf(id)), ' ', stateChip(id))))];
}

function branchHead() {
  const d = S.diff;
  const n = reviewOrder().filter((id) => id !== W).length;
  const tgt = S.mode === 'head' ? 'HEAD' : 'the worktree';
  return [h('h2', { class: 'cb-subj' }, `Whole branch: ${S.baseRef} → ${tgt}`),
    h('div', { class: 'cb-meta muted' }, `${n} commit${n === 1 ? '' : 's'}${S.mode !== 'head' ? ', uncommitted changes included' : ''}${d && d.baseFound === false ? ' · base not found: from the root commit' : ''}`)];
}

export function renderCommitBar() {
  const bar = $('#commitbar');
  if (!bar) return;
  document.title = pageTitle();
  if (S.gone || !S.wt) {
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
  const nav = h('div', { id: 'cb-nav', class: 'cb-nav' },
    h('button', { class: 'btn ghost cb-step', type: 'button', disabled: !older || null, onclick: olderCommit, 'data-action': 'commit.older', dataset: { tip: older ? subjectOf(older) || endLabel(older) : 'No older commit' }, 'aria-label': 'Older commit' }, icon('left')),
    h('span', { class: 'cb-pos', title: 'Position in the branch, oldest first' }, pos ? positionText(pos) : order.length ? `all ${order.length}` : ''),
    h('button', { class: 'btn ghost cb-step', type: 'button', disabled: !newer || null, onclick: newerCommit, 'data-action': 'commit.newer', dataset: { tip: newer ? subjectOf(newer) || endLabel(newer) : 'No newer commit' }, 'aria-label': 'Newer commit' }, icon('right')),
    h('span', { class: 'cb-mini' }, one ? subjectOf(one) : inCommits ? `${ids.length} commits` : 'Whole branch'),
    h('span', { class: 'grow' }),
    next ? h('button', { class: 'btn ghost cb-next', type: 'button', onclick: goNextUnread, 'data-action': 'commit.nextUnread', dataset: { tip: subjectOf(next) || endLabel(next) } }, 'Next unread', icon('arrow'))
      : order.length ? h('span', { class: 'cb-done muted small' }, '✓ all read') : null);
  let head;
  if (!inCommits) head = branchHead();
  else if (one) head = commitHead(one);
  else if (ids.length) head = rangeHead(ids);
  else head = [h('h2', { class: 'cb-subj' }, `${endLabel(S.from)}..${endLabel(S.to)}`)];
  put(bar, nav, h('div', { class: 'cb-head', id: 'cb-head' }, ...head));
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
on('narrow', () => watchHead());
on('reset', () => { expanded.clear(); });
