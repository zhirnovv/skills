// Deck: commits, their files and the code are three levels of one page, with
// a path back up. The code has its files on the left; conversations stay on
// the right. State lives in S
// (state.js); the server is the source of truth and pushes changes over
// /api/events. This module only wires the page up.

import { initStructure, setSurface } from './structure.js';
import { initOverview } from './overview.js';
import { initContext, openArtifacts, syncReader } from './artifacts.js';
import { $, $$ } from './dom.js';
import { S, NARROW, viewQuery, rangeOf, readUrl, readPrefs, on, liveView, dropLegacyViewedAt } from './state.js';
import { start, loadDiff, refreshDiff, loadThreads, refresh, switchWorktree, applyUrl } from './data.js';
import { toast } from './toast.js';
import { initUnsent } from './unsent.js';
import { setCompare, setStyle, applyStyle, initViewControls } from './controls.js';
import { foldTree, showFocus } from './files.js';
import { renderTree } from './tree.js';
import { openThread, initPanel } from './panel.js';
import { initPanes, togglePane, initResizers, initNarrow } from './layout.js';
import './commitbar.js';
import './live.js';
import { initKeys } from './keys/index.js';
import { initTooltips } from './tooltip.js';

function wire() {
  initContext();
  $('#wt').addEventListener('change', (e) => {
    // Give the keys back (b focused it).
    e.target.blur();
    // Switching from Artifacts shows the other worktree's.
    const reading = $('#reader').open;
    switchWorktree(e.target.value);
    if (reading) openArtifacts();
  });
  for (const b of $$('#compare button[data-mode]')) {
    b.addEventListener('click', () => {
      $('#view-options').hidePopover();
      if (S.commits) setSurface('structure', false);
      setCompare(b.dataset.mode);
    });
  }
  for (const b of $$('#style button')) b.addEventListener('click', () => setStyle(b.dataset.style));
  $('#refresh').addEventListener('click', refresh);
  let filterTimer;
  const filter = $('#tree-filter');
  const applyFilter = () => {
    clearTimeout(filterTimer);
    filterTimer = null;
    renderTree();
  };
  filter.addEventListener('input', () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(applyFilter, 80);
  });
  filter.addEventListener('blur', () => { if (filterTimer) applyFilter(); });
  initViewControls();
  // The tree's Collapse / Expand all: an unavailable one says why (tree.js
  // renderFoldButtons keeps it focusable, aria-disabled).
  for (const [id, close] of [['#tree-fold', true], ['#tree-unfold', false]]) {
    $(id).addEventListener('click', () => foldTree(close));
  }

  initPanes();
  for (const [side, win] of [['left', 'tree'], ['right', 'threads']]) {
    $('#toggle-' + side).onclick = () => {
      togglePane(win);
      if (matchMedia(NARROW).matches && !S.layout.hidden[side]) $('#' + side).scrollIntoView();
    };
  }

  initStructure();
  initOverview();
  initKeys();
  initTooltips();

  // Refresh on focus (throttled): worktree edits (yours, or an agent's in a
  // chat session) don't touch the index, so the stat watch can't see them.
  let lastFocus = Date.now();
  window.addEventListener('focus', () => {
    if (Date.now() - lastFocus > 5000 && liveView() && S.worktrees.length && !S.gone) refreshDiff();
    lastFocus = Date.now();
  });

  initNarrow();
  on('narrow', applyStyle);

  // Back / forward between the views the user picked (writeUrl push).
  window.addEventListener('popstate', async () => {
    // Opening a document leaves the mounted diff, scroll and drafts intact.
    // The level and the document show at once, not after the diff: by then
    // you may have moved on.
    let load = null;
    if (rangeOf(location.search) !== rangeOf(viewQuery())) load = applyUrl();
    else {
      readUrl();
      S.landing = false;
      if (S.surface === 'code' && (!S.diff || S.diff.structure)) load = loadDiff();
    }
    setSurface(S.surface, false);
    if (S.surface === 'code') showFocus();
    syncReader();
    await load;
  });
}

async function main() {
  const note = readUrl();
  readPrefs();
  // An older deck's "changed since viewed" bookkeeping; its viewed marks
  // themselves are migrated as their files show (files.migrateLegacy).
  dropLegacyViewedAt();
  initPanel();
  wire();
  initUnsent();
  initResizers();
  if (note) toast(note);
  on('worktree', syncReader); // a document doesn't wait for the diff
  await start();
}

main();

// Exposed for debugging in the console.
window.deck = { S, loadDiff, loadThreads, openThread };
