// vr: branch review page. Three panes: commits and files, diff (the
// commit bar over one lazily rendered @pierre/diffs FileDiff per file),
// conversations. State lives in S
// (state.js); the server is the source of truth and pushes changes over
// /api/events. This module only wires the page up.

import { $, $$ } from './dom.js';
import { S, store, readUrl, readPrefs, on, liveView, dropLegacyViewedAt } from './state.js';
import { initMenus } from './menu.js';
import { start, loadDiff, loadThreads, refresh, switchWorktree, applyUrl } from './data.js';
import { SEND } from './actions.js';
import { toast } from './toast.js';
import { initUnsent } from './unsent.js';
import { setCompare, setStyle, applyStyle, initViewControls } from './controls.js';
import { foldTree } from './files.js';
import { renderTree } from './tree.js';
import { openThread, initPanel } from './panel.js';
import { setPane, clickPane, initResizers, initNarrow, initGraphSplit } from './layout.js';
import './commitbar.js';
import { initKeys } from './keys/index.js';
import { initTooltips } from './tooltip.js';

function wire() {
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
