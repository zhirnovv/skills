// Left-panel head: worktree picker, compare modes, commit picker, diff style.

import { $, $$, h, put, keepFocus, retryBtn } from './dom.js';
import { shortSha, baseName } from './fmt.js';
import { S, store, effectiveStyle } from './state.js';
import { toast } from './toast.js';
import { loadDiff, loadLog, start } from './data.js';
import { resetEstimates } from './files.js';
import { focusItem, setMenuDisabled } from './menu.js';

// The listed worktrees; one deleted on disk while shown (data.worktreeGone)
// stays named, unpickable, until another is picked.
export function renderWorktrees() {
  const missing = S.wt && !S.worktrees.some((w) => w.path === S.wt);
  put($('#wt'),
    missing ? h('option', { value: S.wt, selected: true, disabled: true }, `${baseName(S.wt)} (${S.gone && S.gone.removed ? 'removed' : 'no longer on disk'})`) : null,
    ...S.worktrees.map((w) =>
      h('option', { value: w.path, selected: w.path === S.wt }, `${w.name}${w.branch && w.branch !== w.name ? ' (' + w.branch + ')' : ''}`),
    ),
  );
}

// While the gone notice shows (data.worktreeGone) there is nothing to
// compare: the modes and the Commits menu are disabled, saying why (the
// keys toast it: keys/lists.compare).
const goneWhy = () => S.gone && `${S.gone.what}: pick another worktree to compare.`;

export function renderCompare() {
  const gone = goneWhy();
  for (const b of $$('#compare button[data-mode]')) {
    b.classList.toggle('on', b.dataset.mode === S.mode);
    b.disabled = !!gone;
    if (b.dataset.tip == null) b.dataset.tip = b.title; // the mode's own tooltip (index.html)
    b.title = gone || b.dataset.tip;
    // Hidden, not disabled, until a Fix has run (never while it is the
    // mode: a URL can name it before the diff says).
    if (b.dataset.mode === 'since') b.hidden = !S.since && S.mode !== 'since';
    b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode));
  }
  const sum = $('#commits-sum');
  setMenuDisabled($('#commits'), !!gone);
  sum.title = gone || '';
  sum.classList.toggle('on', S.mode === 'commits');
  sum.firstChild.textContent = S.mode === 'commits' ? commitLabel() : 'Commits';
  const d = S.diff;
  let label = '', title = d ? `diff ${d.base} → ${d.target}` : '';
  // The server fell back to the root commit: the base ref is unknown here
  // (or shares no history), so the diff holds the whole branch history.
  const noBase = d && d.baseFound === false && (d.mode === 'worktree' || d.mode === 'head');
  if (d) {
    // Commits: the picked commits, as the Commits button names them (the
    // diff's base, the first one's parent, is in the tooltip).
    const tgt = { worktree: 'worktree', head: 'HEAD', since: 'worktree' }[d.mode] || '';
    const base = noBase ? 'base not found: root' : { since: 'before Claude' }[d.mode] || S.baseRef;
    label = d.mode === 'commits' ? commitLabel() : `${base} → ${tgt}`;
  }
  if (noBase) title = `Base ${S.baseRef} was not found (or shares no history with HEAD), so this diffs from the root commit. Start vr with VR_BASE set to the branch to review against, e.g. VR_BASE=origin/main.\n${title}`;
  $('#range').textContent = label;
  $('#range').title = title;
  $('#range').classList.toggle('warn', !!noBase);
  for (const b of $$('#style button')) {
    b.classList.toggle('on', b.dataset.style === S.diffStyle);
    b.setAttribute('aria-pressed', String(b.dataset.style === S.diffStyle));
  }
}

// The picked commits by sha (the diff hands back full shas; a commit off
// the log, amended away or on main, still names itself). A range reads
// 'from → to', as the compare label does.
function commitLabel() {
  if (S.from && S.to && S.from !== S.to) return `${shortSha(S.from)} → ${shortSha(S.to)}`;
  if (S.to || S.from) return shortSha(S.to || S.from);
  return 'HEAD commit';
}

// Rebuilds the list; a focused commit keeps focus (by sha: keepFocus).
export function renderCommits() {
  keepFocus(renderCommitList);
}

function renderCommitList() {
  const list = $('#commits-list');
  const cs = (S.log && S.log.commits) || [];
  if (S.gone) {
    put(list, h('div', { class: 'muted menu-note' }, `${S.gone.what}.`));
    return;
  }
  if (!S.log) {
    put(list, h('div', { class: 'muted menu-note' }, 'Loading commits…'));
    return;
  }
  if (S.log.error) {
    put(list, h('div', { class: 'menu-note' },
      h('div', { class: 'err' }, `Could not load commits: ${S.log.error}`),
      retryBtn(() => { S.log = null; renderCommits(); loadLog(); })));
    return;
  }
  if (!cs.length) {
    put(list, h('div', { class: 'muted menu-note' }, `No commits since ${S.baseRef}.`));
    return;
  }
  // Selected range: indices between from (oldest) and to (newest); list is newest first.
  const iTo = cs.findIndex((c) => c.sha === S.to);
  const iFrom = cs.findIndex((c) => c.sha === S.from);
  put(list,
    h('div', { class: 'muted small menu-note' }, 'Pick a commit; then reopen and shift-click (Shift-Enter) another for a range.'),
    ...cs.map((c, i) => {
      const sel = S.mode === 'commits' && iTo >= 0 && iFrom >= 0 && i >= Math.min(iTo, iFrom) && i <= Math.max(iTo, iFrom);
      return h('button', {
        class: 'commit' + (sel ? ' on' : ''),
        dataset: { sha: c.sha },
        title: `${c.sha}\n${c.author} · ${c.date}`,
        onclick: (e) => pickCommit(c.sha, e.shiftKey),
      }, h('code', null, shortSha(c.sha)), h('span', { class: 'subj' }, c.subject), h('span', { class: 'muted small' }, (c.date || '').slice(0, 10)));
    }),
  );
}

// The first click of a shift-click range, as a sha: a log refresh shifts
// every index, never the sha.
let anchorSha = null;
// A new worktree's log has other commits; the old anchor means nothing there.
export function resetCommitAnchor() {
  anchorSha = null;
}

// After a reload in commits mode the anchor is the selected commit, so a
// shift-click extends the selection from the URL's range.
export function seedCommitAnchor() {
  if (S.mode !== 'commits' || anchorSha) return;
  const cs = (S.log && S.log.commits) || [];
  const c = cs.find((x) => x.sha === S.to) || cs.find((x) => x.sha === S.from);
  if (c) anchorSha = c.sha;
}

function pickCommit(sha, range) {
  const cs = S.log.commits;
  const i = cs.findIndex((c) => c.sha === sha);
  const j = range && anchorSha ? cs.findIndex((c) => c.sha === anchorSha) : -1;
  if (i < 0) return;
  if (j >= 0) {
    S.to = cs[Math.min(i, j)].sha; // newest (the log is newest first)
    S.from = cs[Math.max(i, j)].sha; // oldest
  } else {
    anchorSha = sha; // no anchor (or it left the log): a single pick
    S.from = S.to = sha;
  }
  S.mode = 'commits';
  // Every pick closes the picker (a range too): a list left open would
  // keep focus on a commit, and the next Space would press it.
  $('#commits').open = false;
  loadDiff({ push: true }); // re-renders the list
}

// Open the commit picker with focus on the selected (or first) commit. The
// list is rendered before opening; nothing re-renders it on open, so the
// focused button stays.
export function openCommitPicker() {
  const d = $('#commits');
  renderCommits();
  d.open = true;
  focusItem(d);
}

export function setCompare(mode) {
  if (mode === 'since' && !S.since) {
    toast('No Claude Fix has run yet, so there is nothing to compare since.');
    return;
  }
  S.mode = mode;
  S.from = S.to = null;
  // Before the worktree list loaded nothing else can (as Refresh does).
  if (!S.worktrees.length) return start();
  loadDiff({ push: true });
}

// The unified / split setting (stored). Files follow it through applyStyle.
export function setStyle(s) {
  if (s === S.diffStyle) return;
  S.diffStyle = s;
  store.set('diffStyle', s);
  renderCompare();
  applyStyle();
}

// Re-render files whose style differs from the effective one (the setting,
// or unified at phone width or in a narrow diff pane; layout.initNarrow
// emits 'narrow' when either changes).
export function applyStyle() {
  const s = effectiveStyle();
  // Split chosen but the pane is too narrow: the button shows it paused.
  const paused = s !== S.diffStyle;
  const sb = $('#style button[data-style="split"]');
  if (sb) {
    sb.classList.toggle('paused', paused);
    sb.title = paused ? 'Split is paused: the diff pane is too narrow, so files show unified. It resumes when the pane is wider.' : '';
  }
  for (const f of S.files) {
    if (f.diffStyle === s) continue;
    f.diffStyle = s;
    if (!f.inst) continue;
    f.inst.setOptions({ ...f.inst.options, diffStyle: s });
    // Range selectors differ per style: the redraw ends in afterFileRender
    // (files.js onPostRender), which repaints and re-applies the key cursor.
    f.inst.rerender();
  }
  resetEstimates();
}
