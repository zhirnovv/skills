// Left-panel head: worktree picker, the whole-branch compare modes
// (Worktree, HEAD), the range label, diff style; and the Files header's
// Inbox / All buttons. The commit graph below them is graph.js's.

import { $, $$, h, put } from './dom.js';
import { get } from './api.js';
import { toast } from './toast.js';
import { baseName } from './fmt.js';
import { S, store, effectiveStyle, effectiveOverflow, on } from './state.js';
import { FILTERS, LABEL, TITLE } from './viewfilter.js';
import { loadDiff, start, switchBase } from './data.js';
import { resetEstimates, setViewFilter } from './files.js';
import { commitLabel } from './graph.js';
import { setTip } from './tooltip.js';

// The commit graph lives in graph.js; data.js and the keys import it from here.
export { renderCommits, resetCommitAnchor, seedCommitAnchor, pickCommit, focusGraph, newerCommit, olderCommit, goNextUnread, goPrevUnread, landingId } from './graph.js';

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
// compare: the modes are disabled, saying why (the keys toast it:
// keys/lists.compare).
const goneWhy = () => S.gone && `${S.gone.what}: pick another worktree to compare.`;

export function renderCompare() {
  const gone = goneWhy();
  for (const b of $$('#compare button[data-mode]')) {
    b.classList.toggle('on', b.dataset.mode === S.mode);
    b.disabled = !!gone;
    setTip(b, gone); // the tooltip's line under the mode's own (tooltip.js)
    b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode));
  }
  const d = S.diff;
  let label = '', title = d ? `diff ${d.base} → ${d.target}` : '';
  // The server fell back to the root commit: the base ref is unknown here
  // (or shares no history), so the diff holds the whole branch history.
  const noBase = d && d.baseFound === false && (d.mode === 'worktree' || d.mode === 'head');
  if (d) {
    // Commits: the picked commits (the diff's base, the first one's
    // parent, is in the tooltip).
    const tgt = { worktree: 'worktree', head: 'HEAD' }[d.mode] || '';
    const base = noBase ? 'base not found: root' : S.baseRef;
    label = d.mode === 'commits' ? commitLabel() : `${base} → ${tgt}`;
  }
  if (noBase) title = `Base ${S.baseRef} was not found (or shares no history with HEAD), so this diffs from the root commit. Pick the branch to review against in Base.\n${title}`;
  $('#range').textContent = label;
  $('#range').title = title;
  $('#range').classList.toggle('warn', !!noBase);
  renderBase();
  for (const b of $$('#style button')) {
    b.classList.toggle('on', b.dataset.style === S.diffStyle);
    b.setAttribute('aria-pressed', String(b.dataset.style === S.diffStyle));
  }
}

export function setCompare(mode) {
  S.mode = mode;
  S.from = S.to = null;
  // Before the worktree list loaded nothing else can (as Refresh does).
  if (!S.worktrees.length) return start();
  return loadDiff({ push: true });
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
  const s = effectiveStyle(), overflow = effectiveOverflow();
  // Split chosen but the pane is too narrow: the button shows it paused.
  const paused = s !== S.diffStyle;
  const sb = $('#style button[data-style="split"]');
  if (sb) {
    sb.classList.toggle('paused', paused);
    setTip(sb, paused ? 'Split is paused: the diff pane is too narrow, so files show unified. It resumes when the pane is wider.' : '');
  }
  for (const f of S.files) {
    if (f.diffStyle === s && (!f.inst || f.inst.options.overflow === overflow)) continue;
    f.diffStyle = s;
    if (!f.inst) continue;
    f.inst.setOptions({ ...f.inst.options, diffStyle: s, overflow });
    // Range selectors differ per style: the redraw ends in afterFileRender
    // (files.js onPostRender), which repaints and re-applies the key cursor.
    f.inst.rerender();
  }
  resetEstimates();
}

// The Files header's Inbox / All buttons (#vfilter): set S.viewFilter
// (files.setViewFilter); built once, then only pressed.
// --- the diff base ---------------------------------------------------------------
// #base holds the URL's base (S.base); empty, its placeholder is the
// server's default. Enter (or picking a suggested branch) applies it, an
// emptied box goes back to the default, Esc leaves it as it was. The
// suggestions are the repo's branches, newest first (/api/refs), loaded
// when the box takes focus.

let defaultBase = '';

export function renderBase() {
  const inp = $('#base');
  if (document.activeElement === inp) return; // never under the user's typing
  inp.value = S.base || '';
  inp.placeholder = S.base ? defaultBase || 'default' : `${S.baseRef || 'default'} (default)`;
}

const badBase = (s) => s.startsWith('-') || /[\s\x00-\x1f\x7f]/.test(s) || s.length > 255;

function applyBase() {
  const inp = $('#base');
  const v = inp.value.trim();
  if (badBase(v)) {
    toast(`'${v}' can't name a branch`, 'err');
    return;
  }
  inp.blur();
  if ((v || null) === S.base) return renderBase();
  $('#view-options').hidePopover();
  switchBase(v);
}

async function loadRefs() {
  try {
    const d = await get('/api/refs', { wt: S.wt });
    defaultBase = d.default;
    put($('#base-refs'), ...d.refs.map((r) => h('option', { value: r })));
    renderBase();
  } catch { /* the box still takes any ref */ }
}

export function pickBase() {
  $('#view-options').showPopover();
  const inp = $('#base');
  inp.focus();
  inp.select();
}

function initBase() {
  const inp = $('#base');
  inp.addEventListener('focus', loadRefs);
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyBase();
    } else if (e.key === 'Escape') {
      inp.value = S.base || ''; // dispatch.js blurs it
    }
  });
  // A suggestion picked from the list applies at once.
  inp.addEventListener('input', (e) => {
    if (e.inputType === 'insertReplacementText' || !e.inputType) applyBase();
  });
  inp.addEventListener('blur', () => setTimeout(renderBase));
  renderBase();
}

export function initViewControls() {
  initBase();
  put($('#vfilter'), ...FILTERS.map((f) => h('button', {
    type: 'button', dataset: { filter: f, tip: TITLE[f] }, 'data-action': 'files.inboxAll',
    onclick: () => setViewFilter(f),
  }, LABEL[f])));
  on('view-filter', renderViewControls);
  renderViewControls();
}

export function renderViewControls() {
  for (const b of $$('#vfilter button')) {
    const on = b.dataset.filter === S.viewFilter;
    b.setAttribute('aria-pressed', String(on));
    b.classList.toggle('on', on);
  }
}
