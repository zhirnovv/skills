// vr: branch review page. Three panes: files, diff (one lazily rendered
// @pierre/diffs FileDiff per file), conversations. State lives in S
// (state.js); the server is the source of truth and pushes changes over
// /api/events. This module only wires the page up.

import { $, $$ } from './dom.js';
import { S, store, readUrl, readPrefs, on } from './state.js';
import { initMenus } from './menu.js';
import { start, loadDiff, loadThreads, refresh, switchWorktree, applyUrl } from './data.js';
import { SEND, VERIFY } from './actions.js';
import { startJobTicker } from './live.js';
import { toast } from './toast.js';
import { initUnsent } from './unsent.js';
import { setCompare, setStyle, applyStyle } from './controls.js';
import { setSort } from './files.js';
import { renderTree } from './tree.js';
import { openThread, initPanel } from './panel.js';
import { setPane, clickPane, initResizers, initNarrow } from './layout.js';
import { initKeys } from './keys/index.js';

function wire() {
  $('#sort').onclick = () => setSort(S.sort === 'viewed' ? 'path' : 'viewed');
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
  $('#verify-changed').addEventListener('click', VERIFY.run);
  $('#tree-filter').addEventListener('input', renderTree);

  for (const side of ['left', 'right']) {
    setPane(side, !store.get('hide-' + side, false));
    $('#toggle-' + side).addEventListener('click', () => clickPane(side));
  }

  initKeys();

  // Refresh on focus (throttled): worktree edits don't touch the index, so
  // the stat watch can't see them.
  let lastFocus = Date.now();
  window.addEventListener('focus', () => {
    if (Date.now() - lastFocus > 5000 && S.mode !== 'commits' && S.worktrees.length && !S.gone) loadDiff({ keepScroll: true });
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
  initMenus();
  initPanel();
  wire();
  initUnsent();
  initResizers();
  startJobTicker();
  if (note) toast(note);
  await start();
}

main();

// Exposed for debugging in the console.
window.vr = { S, loadDiff, loadThreads, openThread };
