// vr: branch review page. Three panes: commits and files, diff (the
// commit bar over one lazily rendered @pierre/diffs FileDiff per file),
// conversations. State lives in S
// (state.js); the server is the source of truth and pushes changes over
// /api/events. This module only wires the page up.

import { get } from './api.js';
import { renderMarkdown } from './md.js';
import { $, $$, h, put } from './dom.js';
import { S, store, readUrl, readPrefs, on, liveView, dropLegacyViewedAt } from './state.js';
import { initMenus } from './menu.js';
import { start, loadDiff, loadThreads, refresh, switchWorktree, applyUrl } from './data.js';
import { SEND } from './actions.js';
import { toast } from './toast.js';
import { initUnsent } from './unsent.js';
import { setCompare, setStyle, applyStyle, initViewControls } from './controls.js';
import { foldTree, setViewFilter, setCollapsed, toggleFolder } from './files.js';
import { renderTree } from './tree.js';
import { openThread, initPanel } from './panel.js';
import { setMax, setPane, clickPane, initResizers, initNarrow, initGraphSplit } from './layout.js';
import './commitbar.js';
import { initKeys } from './keys/index.js';
import { initTooltips } from './tooltip.js';

async function allCode() {
  const wt = S.wt;
  if (!wt) return;
  if (S.mode !== 'worktree') await setCompare('worktree');
  if (S.wt !== wt || S.mode !== 'worktree' || !S.diff) return;
  setViewFilter('all');
  $('#tree-filter').value = '';
  for (const d of S.folders.values()) if (d.collapsed || d.treeShut) toggleFolder(d, false, { render: false });
  for (const f of S.files) if (f.collapsed && !f.empty) setCollapsed(f, false, { render: false });
  renderTree();
  $('#center').scrollTop = 0;
  if (S.layout.max && S.layout.max !== 'diff') setMax(null);
  if (matchMedia('(max-width:900px)').matches) $('#center').scrollIntoView();
}

function initContext() {
  const button = $('#context-toggle'), panel = $('#context');
  function close() {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    put(panel);
  }
  on('reset', close);
  button.onclick = async () => {
    if (!panel.hidden || !S.wt) return close();
    setPane('right', true);
    $('#right').scrollTop = 0;
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    put(panel, 'Loading…');
    if (matchMedia('(max-width:900px)').matches) panel.scrollIntoView();
    try {
      const { text } = await get('/api/context', { wt: S.wt }, { latest: 'context' });
      put(panel, h('b', null, 'Project context'), text.trim()
        ? h('div', { class: 'md' }, renderMarkdown(text))
        : h('p', { class: 'muted' }, 'No local context in project/CONTEXT.md yet.'));
    } catch (e) {
      if (!e.quiet) put(panel, e.message);
    }
  };
}

function wire() {
  initContext();
  $('#all-code').onclick = allCode;
  $('#wt').addEventListener('change', (e) => {
    // Give the keys back (Space w focused it).
    e.target.blur();
    switchWorktree(e.target.value);
  });
  for (const b of $$('#compare button[data-mode]')) {
    b.addEventListener('click', () => setCompare(b.dataset.mode));
  }
  for (const b of $$('#style button')) b.addEventListener('click', () => setStyle(b.dataset.style));
  $('#refresh').addEventListener('click', refresh);
  $('#send-open').addEventListener('click', SEND.run);
  $('#tree-filter').addEventListener('input', () => renderTree());
  initViewControls();
  // The tree's Collapse / Expand all: an unavailable one says why (tree.js
  // renderFoldButtons keeps it focusable, aria-disabled).
  for (const [id, close] of [['#tree-fold', true], ['#tree-unfold', false]]) {
    $(id).addEventListener('click', () => foldTree(close));
  }

  for (const side of ['left', 'right']) {
    setPane(side, !store.get('hide-' + side, false));
    $('#toggle-' + side).addEventListener('click', () => clickPane(side));
  }

  initKeys();
  initTooltips();

  // Refresh on focus (throttled): worktree edits (yours, or Claude's in a
  // chat session) don't touch the index, so the stat watch can't see them.
  let lastFocus = Date.now();
  window.addEventListener('focus', () => {
    if (Date.now() - lastFocus > 5000 && liveView() && S.worktrees.length && !S.gone) loadDiff({ keepScroll: true });
    lastFocus = Date.now();
  });

  initNarrow();
  on('narrow', applyStyle);

  // Back / forward between the views the user picked (writeUrl push).
  window.addEventListener('popstate', applyUrl);
}

async function main() {
  const note = readUrl();
  readPrefs();
  // An older vr's "changed since viewed" bookkeeping; its viewed marks
  // themselves are migrated as their files show (files.migrateLegacy).
  dropLegacyViewedAt();
  initMenus();
  initPanel();
  wire();
  initUnsent();
  initResizers();
  initGraphSplit();
  if (note) toast(note);
  await start();
}

main();

// Exposed for debugging in the console.
window.vr = { S, loadDiff, loadThreads, openThread };
