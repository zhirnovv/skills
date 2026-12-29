// Neovim-style keyboard layer.
//
// Three windows, each with its own cursor: the file tree, the diff and the
// thread list. The diff cursor walks rows: folder headers, file headers and
// diff lines (both sides, in unified order). Modes: normal, visual (linewise
// selection inside one file) and insert (a text box has focus; Esc leaves
// it). Keys take counts (5j, 3]c); multi-key sequences show a which-key
// popup. Every binding lives in bindings.js, which also generates the help.
//
//   state.js     K (the key layer's state) and L (= S.layout)
//   dispatch.js  keydown -> binding: tokens, counts, pending sequences, MAPS
//   cursor.js    the diff rows and cursor, motions, folds, viewed, visual
//   lists.js     tree and thread list cursors, thread verbs, windows
//   hud.js       which-key, help, status line
//   bindings.js  the keymap
//   index.js     initKeys: DOM listeners and bus subscriptions

import { $, editable } from '../dom.js';
import { on } from '../state.js';
import { setFilterHooks } from '../files.js';
import { toggleMax } from '../layout.js';
import { K, L, WIN_ZONE, winOf } from './state.js';
import { onKey, reset, CURSOR_ROWS } from './dispatch.js';
import { initBranch } from './branch.js';
import { initHud, status, toggleHelp } from './hud.js';
import { defineBindings } from './bindings.js';
import {
  invalidateRows, curRow, onScreen, fileInView, repaint, setCursor, fileRow,
  dropPainted, onFileRendered, onMouseLine, screenOffset, scrollToOffset, scrollTo, filterFallback, filterAnchor,
} from './cursor.js';
import { followTree, paintTree, enterWin, setWin, filterDone, onOpenThread, focusThreadRow } from './lists.js';

export function initKeys() {
  defineBindings();
  initBranch();
  initHud();

  document.addEventListener('keydown', onKey);
  // Capture phase, so it works from inside a text box too. Like any other
  // key it drops a pending sequence (g, Shift-Esc, g must not jump), and
  // over the ? help it only closes the help.
  window.addEventListener('keydown', (e) => {
    if ($('#reader').open || $('#st-dialog').open || e.key !== 'Escape' || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    reset();
    if (K.help) toggleHelp(false);
    else toggleMax();
    status();
  }, true);

  // A pending sequence never survives focus moving into a text box or a
  // mouse click. Focus moving into a zone (Tab, a skip link) makes it the
  // keyboard window, as a click does; a focused tree or thread-list row
  // is also that window's cursor. A text box only drops the sequence.
  document.addEventListener('focusin', (e) => {
    const t = e.target;
    if (editable(t)) {
      reset();
      return status();
    }
    const w = winOf(t);
    const row = t.closest && t.closest(CURSOR_ROWS);
    if (w === 'tree' && row) {
      K.treeKey = row.dataset.k;
      if (L.win !== 'tree') enterWin('tree', { follow: false });
      else paintTree(false);
    } else if (w === 'threads' && row) {
      focusThreadRow(row.dataset.tid);
    } else if (w && L.win !== w) {
      enterWin(w, { follow: false });
    }
    status();
  });
  document.addEventListener('focusout', () => setTimeout(status, 0));
  document.addEventListener('pointerdown', () => { if (reset()) status(); }, true);
  // A button or menu summary clicked with the mouse gives focus back (as
  // the Viewed checkbox and tree rows do), so Enter, Space and the keys
  // don't re-trigger it. Keyboard presses (detail 0) keep focus there.
  document.addEventListener('click', (e) => {
    const b = e.detail > 0 && e.target.closest && e.target.closest('button, summary');
    if (b && document.activeElement === b) b.blur();
  });

  // Scrolling the diff (wheel, trackpad, scrollbar) also moves the tree's
  // highlight, outside the files window: to the cursor's file while the
  // cursor is on screen, else to the file at the top of the view.
  // The diff scrolls in its pane, or with the page in the stacked layout.
  let scrollTick = 0;
  const onDiffScroll = () => {
    // In the files window the tree cursor is the keys' own: a scroll its
    // folds or viewed marks cause must not move it.
    if (scrollTick || L.win === 'tree') return;
    scrollTick = requestAnimationFrame(() => {
      scrollTick = 0;
      const row = K.c ? curRow() : null;
      if (row && onScreen(row) && row.kind !== 'folder') return followTree(K.c);
      const f = fileInView();
      if (f) followTree({ kind: 'file', path: f.meta.path, dir: f.folder ? f.folder.dir : null });
    });
  };
  $('#center').addEventListener('scroll', onDiffScroll, { passive: true });
  window.addEventListener('scroll', onDiffScroll, { passive: true });

  // A click in a zone makes it the keyboard window (leaving visual mode),
  // without revealing or maximizing anything. Pointerdown in the capture
  // phase: a T-NNN tag stops its pointerdown (and so the mousedown) from
  // reaching the diff library, not this.
  for (const [w, sel] of Object.entries(WIN_ZONE)) {
    $(sel).addEventListener('pointerdown', () => {
      if (L.win !== w) enterWin(w, { follow: false });
    }, true);
  }

  // A click on a tree row puts the tree cursor there (a folder's click
  // folds it; a file's also moves the diff cursor, which the tree follows).
  $('#tree').addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button[data-k]');
    if (!b) return;
    K.treeKey = b.dataset.k;
    paintTree(false);
    status();
  });

  // Skip links: focus the first stop of a region (the tree's is its cursor row).
  for (const b of document.querySelectorAll('.skip')) {
    b.addEventListener('click', () => {
      const box = $(b.dataset.skip);
      setWin(box.id === 'tree' ? 'tree' : box.id === 'right' ? 'threads' : 'diff');
      const to = box && box.querySelector('[tabindex="0"], button:not([tabindex="-1"]), input, a[href]');
      if (to) to.focus();
      else b.blur();
    });
  }

  const filter = $('#tree-filter');
  filter.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      filter.blur();
      filterDone();
    } else if (e.key === 'Escape' && !e.shiftKey) {
      e.preventDefault();
      filter.blur();
      setWin('tree');
    }
  });
  status();

  // What changed elsewhere, through the bus (state.js). The diff row list is
  // cached: anything that can change the rows marks it dirty.
  for (const ev of ['files', 'tree', 'fold', 'file-rendered', 'threads', 'repaint', 'reset', 'filtered', 'focus']) on(ev, invalidateRows);

  // The view filter (files.applyViewFilter) moves the cursors off rows it
  // hides and keeps the cursor's row in place.
  setFilterHooks({
    fallback: (hides) => {
      filterFallback(hides);
      invalidateRows();
    },
    anchor: (stays) => filterAnchor(stays),
  });
  // An undo (u, the toast's Undo) put a file back: the cursor of the
  // window the keys are in goes to it, so x can mark it again.
  on('viewed-undone', (f) => {
    invalidateRows();
    if (L.win === 'tree') {
      K.treeKey = 'f:' + f.meta.path;
      paintTree(true);
      return status();
    }
    const row = fileRow(f);
    if (row) setCursor(row, { scroll: 'nearest' });
  });
  on('tree', () => paintTree(false));
  // The file list is rebuilt (a compare switch, a refresh): a cursor row
  // on screen keeps its place there. When its row left the diff the cursor
  // falls back to the nearest line (cursor.locate), which takes that place,
  // or to its file's or folder's header, scrolled into view; either way
  // the view shows where the cursor went and motions go on from it. A
  // cursor off screen moves nothing (the files keep their scroll).
  let kept = null;
  on('files-will-build', () => {
    const row = K.c ? curRow() : null;
    kept = row ? { key: row.key, off: screenOffset(row) } : null;
  });
  on('files', () => {
    dropPainted();
    const was = kept;
    kept = null;
    const row = was && was.off != null ? curRow() : null;
    if (!row) return repaint(null);
    setCursor(row, { scroll: null, keepThread: true });
    if (row.key === was.key || row.kind === 'line') scrollToOffset(row, was.off);
    else scrollTo(row, 'nearest');
  });
  on('threads', () => status());
  on('focus', () => repaint(null));
  on('file-tab', () => status());
  on('reader', () => status());
  const reader = document.getElementById('reader');
  reader.addEventListener('focusin', () => status());
  reader.addEventListener('focusout', () => setTimeout(status));
  on('file-rendered', (f) => onFileRendered(f));
  on('repaint', () => repaint(null));
  on('mouse-line', (f, side, line) => {
    onMouseLine(f, side, line);
    if (L.win !== 'diff') enterWin('diff', { follow: false });
    else status();
  });
  // A click in the file tree puts the diff cursor on that file. Opening a
  // thread (keepThread) moves it only when it is in another file.
  on('file-cursor', (f, { keepThread = false } = {}) => {
    if (keepThread && K.c && K.c.path === f.meta.path) return;
    const row = fileRow(f);
    if (row) setCursor(row, { scroll: null, keepThread });
  });
  on('open-thread', (tid) => onOpenThread(tid));
  // Worktree switch: every cursor of the old view goes.
  on('reset', () => {
    reset();
    K.c = K.vis = K.thread = null;
    K.visual = false;
    K.treeKey = null;
    K.treeIdx = 0;
    dropPainted();
    status();
  });
  // Layout changes the key layer follows (layout.js toggleMax / togglePane).
  on('set-win', (w) => setWin(w));
  on('max-toggled', () => {
    if (L.win === 'diff' && K.c) repaint('center');
    status();
  });
}
