// The list windows (file tree, thread list), the thread verbs, and moving
// between windows. Window-dependent motions (down, halfPage, edge, enter)
// dispatch from here to the diff cursor (cursor.js) or a list.

import { $, clamp, scrollIntoPaneY, paneView, editable, tipText } from '../dom.js';
import { lineKey, annSide } from '../fmt.js';
import { S, emit } from '../state.js';
import { fallbackIndex } from '../viewfilter.js';
import { FILTERS, whyNoCode, visibleThreads, fileOfThread } from '../model.js';
import { toast } from '../toast.js';
import { revealFile, scrollToFile, focusOn } from '../files.js';
import { foldFromTree, treeQuery } from '../tree.js';
import { card, openThread, renderPanel, setFilter } from '../panel.js';
import { focusGraph } from '../controls.js';
import { closeDraft, draftText } from '../composer.js';
import { PANE, applyLayout, paneShown, setPane, setMax } from '../layout.js';
import { K, L, WIN_ORDER, winOf } from './state.js';
import { diffRows, curRow, noRows, setCursor, diffMove, rel, gotoLine, halfPageDiff, foldFile, foldFolder, exitVisual, fileRow } from './cursor.js';
import { structureMove } from '../structure.js';
import { fileMove, fileLine } from '../fileview.js';
import { branchDown, branchHalf, branchEdge } from './branch.js';

// --- the tree -----------------------------------------------------------------------

export function treeButtons() {
  return [...$('#tree').querySelectorAll('button[data-k]')];
}

// The cursor row's index: its key's row; a file hidden under a folded
// folder falls back to that folder (as followTree does), else the old index.
export function treeIndex(btns) {
  const at = (k) => (k ? btns.findIndex((b) => b.dataset.k === k) : -1);
  let i = at(K.treeKey);
  if (i < 0 && K.treeKey && K.treeKey.startsWith('f:')) {
    const f = S.byPath && S.byPath.get(K.treeKey.slice(2));
    if (f && f.folder) i = at('d:' + f.folder.dir);
  }
  if (i < 0) i = clamp(K.treeIdx, 0, btns.length - 1);
  return i;
}

// The cursor row is also the tree's one Tab stop (a roving tabindex), and
// focus follows it while the tree holds focus.
export function paintTree(scroll) {
  const btns = treeButtons();
  for (const b of $('#tree').querySelectorAll('.kcur')) b.classList.remove('kcur');
  if (!btns.length) return;
  const i = treeIndex(btns);
  K.treeIdx = i;
  K.treeKey = btns[i].dataset.k;
  btns[i].classList.add('kcur');
  for (const b of btns) b.tabIndex = b === btns[i] ? 0 : -1;
  const ae = document.activeElement;
  if (ae !== btns[i] && ae && ae.closest && ae.closest('#tree')) btns[i].focus({ preventScroll: true });
  if (scroll) scrollTreeTo(btns[i]);
}

// Scroll the tree pane only (scrollIntoView would also move other panes),
// keeping the row clear of the sticky header.
function scrollTreeTo(b) {
  const pane = $('#left-scroll');
  const head = pane.querySelector('.tree-top'); // the Files header and its note, sticky
  scrollIntoPaneY(pane, b, 'nearest', 'auto', { top: (head ? head.offsetHeight : 0) + 8, bottom: 8, margin: b.getBoundingClientRect().height });
}

// The tree follows the diff cursor: its file, or its folder when the file
// is hidden (folder collapsed, or filtered out).
export function followTree(ref) {
  if (!ref) return;
  const btns = treeButtons();
  const want = ref.kind === 'folder' ? ['d:' + ref.dir] : ['f:' + ref.path, 'd:' + ref.dir];
  const b = want.map((k) => btns.find((x) => x.dataset.k === k)).find(Boolean);
  if (!b) return;
  // Following scrolls the tree's own pane only: in the stacked layout the
  // page is what scrolls, and following must not pull it to the tree.
  const scroll = L.win === 'tree' || paneView($('#left-scroll')).el === $('#left-scroll');
  if (K.treeKey === b.dataset.k && b.classList.contains('kcur')) return scroll && scrollTreeTo(b);
  K.treeKey = b.dataset.k;
  K.treeIdx = btns.indexOf(b);
  paintTree(scroll);
}

// Before the view filter hides files: a tree cursor on a row about to go
// moves to the nearest row that stays (cursor.filterFallback calls it).
export function treeFallback(hides) {
  const btns = treeButtons();
  if (!btns.length) return;
  const keep = btns.map((b) => {
    const k = b.dataset.k;
    if (k.startsWith('f:')) {
      const f = S.byPath.get(k.slice(2));
      return !!f && !hides(f);
    }
    const d = S.folders && S.folders.get(k.slice(2));
    return !!d && d.files.some((f) => !hides(f));
  });
  const i = treeIndex(btns);
  if (keep[i]) return;
  const j = fallbackIndex(keep, i);
  if (j < 0) return;
  K.treeKey = btns[j].dataset.k;
  K.treeIdx = j;
}

function treeMove(fn) {
  const btns = treeButtons();
  if (!btns.length) return;
  const i = clamp(fn(btns, treeIndex(btns)), 0, btns.length - 1);
  K.treeIdx = i;
  K.treeKey = btns[i].dataset.k;
  paintTree(true);
  emit('status');
}

// The tree cursor's row key, or null when the tree shows no rows (an
// empty view, or a filter nothing matches).
export function treeKeyNow() {
  const btns = treeButtons();
  return btns.length ? btns[treeIndex(btns)].dataset.k : null;
}

function treeItem() {
  const k = treeKeyNow();
  if (!k) return null;
  if (k.startsWith('d:')) return { dir: S.folders.get(k.slice(2)) };
  return { file: S.byPath.get(k.slice(2)) };
}

// Why the tree has no row to act on (the status line shows it too).
export function noFiles() {
  if (treeQuery()) return 'No files match the filter';
  return 'No files in this view';
}

// The tree cursor's item for a verb; none toasts why.
export function treeTarget() {
  const it = treeItem();
  if (!it) toast(`${noFiles()}.`);
  return it;
}

const FOLDERS_OPEN = 'Folders stay open while the filter is set.';

function treeOpen(focusDiff) {
  const it = treeTarget();
  if (!it) return;
  if (it.dir) {
    focusOn(it.dir.dir + '/' === '/' ? './' : it.dir.dir + '/');
    if (focusDiff) setWin('diff');
    return;
  }
  const f = it.file;
  scrollToFile(f);
  const row = fileRow(f);
  if (row) setCursor(row, { scroll: null });
  if (focusDiff) setWin('diff');
}

export function treeLeft() {
  const it = treeTarget();
  if (!it) return;
  if (it.dir) {
    if (it.dir.treeShut) return emit('back');
    if (!foldFromTree(it.dir, true)) toast(FOLDERS_OPEN);
    return;
  }
  K.treeKey = 'd:' + it.file.folder.dir;
  paintTree(true);
  emit('status');
}

export function treeRight() {
  const it = treeTarget();
  if (!it) return;
  if (it.dir) {
    if (!(it.dir.treeShut && foldFromTree(it.dir, false))) treeMove((b, i) => i + 1);
    return;
  }
  treeOpen(true);
}

export function findFile() {
  setWin('tree');
  const inp = $('#tree-filter');
  inp.focus();
  inp.select();
}

// Filter Enter: the tree cursor goes to the first match (not the diff
// cursor's file). With the filter empty nothing was searched for: the
// cursor stays on its row.
export function filterDone() {
  setWin('tree', { follow: false });
  if (treeQuery()) {
    K.treeIdx = 0;
    const first = treeButtons().find((b) => b.dataset.k.startsWith('f:'));
    K.treeKey = first ? first.dataset.k : null;
  }
  paintTree(true);
  emit('status');
}

// --- the thread list ---------------------------------------------------------------------

// The thread list's cursor is S.cursorId; an id not in the list is no cursor.
function cursorIndex(list) {
  return list.findIndex((t) => t.id === S.cursorId);
}

// j/k in the list open the thread there; the diff cursor follows it
// (onOpenThread), so the diff-side verbs act on the same thread.
// A thread-list row reached with Tab (index.js focusin): the threads
// window, with its cursor on that row. Enter then acts on it.
export function focusThreadRow(tid) {
  if (!tid || (S.cursorId === tid && L.win === 'threads')) return;
  S.cursorId = tid;
  if (L.win !== 'threads') enterWin('threads', { follow: false });
  renderPanel();
}

function threadMove(fn) {
  const list = visibleThreads(S);
  if (!list.length) return;
  const t = list[clamp(fn(list, cursorIndex(list)), 0, list.length - 1)];
  S.cursorId = t.id;
  K.thread = t.id;
  renderPanel();
  openThread(t.id);
  emit('status');
}

// The diff row of a thread: its first line when the diff shows it, else its
// file's header.
function threadRow(t, f) {
  const rows = diffRows();
  const placed = t.anchor && t.anchor.lines && (f.threads || []).some((x) => x.id === t.id);
  const key = placed ? lineKey(f.meta.path, annSide(t.side), t.anchor.lines[0]) : 'f:' + f.meta.path;
  return rows.find((r) => r.key === key) || rows.find((r) => r.key === 'f:' + f.meta.path);
}

// Every open goes through panel.openThread, which emits 'open-thread': the
// keys act on that thread, and outside the diff window the diff cursor
// moves to it (the diff scroll is showCode's).
export function onOpenThread(tid) {
  K.thread = tid || null;
  if (tid && L.win !== 'diff') {
    const t = S.byId.get(tid);
    const f = t && fileOfThread(S, t);
    const row = f && threadRow(t, f);
    if (row) return setCursor(row, { scroll: null, keepThread: true });
  }
  emit('status');
}

function threadAtRow(row) {
  if (!row || !row.f) return null;
  if (row.kind === 'line') {
    const ts = (row.f.threads || []).filter((t) => annSide(t.side) === row.side && t.anchor && t.anchor.lines && t.anchor.lines[0] <= row.line && row.line <= t.anchor.lines[1]);
    return ts.length ? ts[ts.length - 1] : null;
  }
  // A file header stands for its threads off the shown lines, which only
  // the list shows: the first of them the list shows under its filter.
  const vis = new Set(visibleThreads(S).map((t) => t.id));
  return (row.f.ghostList || []).find((t) => vis.has(t.id)) || null;
}

// The thread the verbs act on: the list cursor's in the threads window;
// elsewhere the thread picked by n/N, the list or a click while its card is
// still open and the diff cursor has not moved (any cursor motion in the
// diff, a click on a line, a filter change, a compare switch, Esc or
// closing the card drops it), else in the diff the thread on the cursor's
// line.
export function curThread() {
  if (L.win === 'threads') { const list = visibleThreads(S); return list[cursorIndex(list)] || null; }
  if (K.thread && S.openThread === K.thread && S.byId.has(K.thread)) return S.byId.get(K.thread);
  return L.win === 'diff' ? threadAtRow(curRow()) : null;
}

// Why there is no thread to act on or jump to when the list has none:
// no threads at all, or none under the filter. null when the list has some.
function noThreads() {
  if (!S.threads.length) return 'No threads yet.';
  if (!visibleThreads(S).length) return 'No threads under this filter; f changes it.';
  return null;
}

// The hint names keys of the window it is pressed in: n / N work in the
// diff and the list, not in the files window.
export function withThread(fn) {
  const t = curThread();
  if (!t) return toast(noThreads() || (L.win === 'tree' ? 'No thread open. Ctrl-l goes to the diff, where n / N jump between threads.' : 'No thread here. n / N jump between threads.'));
  fn(t, card(t.id));
}

// Threads in reading order: folder, file, then line (ghosts first).
function threadOrder() {
  const vis = new Set(visibleThreads(S).map((t) => t.id));
  const out = [];
  for (const d of S.folders ? S.folders.values() : []) {
    for (const f of d.files) {
      const ls = [...(f.threads || [])].sort((a, b) => a.anchor.lines[1] - b.anchor.lines[1]);
      for (const t of [...(f.ghostList || []), ...ls]) if (vis.has(t.id)) out.push({ t, f });
    }
  }
  for (const t of S.panelOnly || []) if (vis.has(t.id)) out.push({ t, f: null });
  return out;
}

// n / N: from the thread the keys act on; in the list window from the list
// cursor; else from the diff cursor (the first thread at or after it).
export function nextThread(dir, count) {
  const order = threadOrder();
  if (!order.length) return toast(noThreads() || 'No threads under this filter.');
  let i = K.thread ? order.findIndex((o) => o.t.id === K.thread) : -1;
  if (i < 0 && L.win === 'threads' && S.cursorId) i = order.findIndex((o) => o.t.id === S.cursorId);
  if (i < 0) {
    const row = curRow();
    const at = threadAtRow(row);
    i = at ? order.findIndex((o) => o.t.id === at.id) : -1;
    if (i < 0) {
      const filePos = new Map();
      let k = 0;
      for (const d of S.folders ? S.folders.values() : []) for (const f of d.files) filePos.set(f.meta.path, k++);
      const pos = (o) => {
        const fi = filePos.get(o.f ? o.f.meta.path : '') ?? 1e9;
        return fi * 1e7 + (o.t.anchor && o.t.anchor.lines && o.f && o.f.threads.includes(o.t) ? o.t.anchor.lines[1] : 0);
      };
      const cp = row && row.f ? filePos.get(row.f.meta.path) * 1e7 + (row.kind === 'line' ? row.line : 0) : row && row.kind === 'folder' && row.d.files[0] ? filePos.get(row.d.files[0].meta.path) * 1e7 - 1 : -1;
      if (dir > 0) {
        i = order.findIndex((o) => pos(o) > cp);
        i = i < 0 ? 0 : i - 1;
      } else {
        let last = -1;
        order.forEach((o, j) => { if (pos(o) < cp) last = j; });
        i = last < 0 ? order.length : last + 1;
      }
    }
  }
  i = ((i + dir * count) % order.length + order.length) % order.length;
  gotoThread(order[i].t, order[i].f);
}

function gotoThread(t, f) {
  if (f) {
    revealFile(f);
    const row = threadRow(t, f);
    if (row) setCursor(row, { scroll: null, keepThread: true });
  }
  K.thread = t.id;
  if (visibleThreads(S).some((x) => x.id === t.id)) {
    S.cursorId = t.id;
    renderPanel();
  }
  openThread(t.id);
  emit('status');
}

// Open t in the panel (without scrolling the diff) and make sure the panel
// is on screen: the verbs that show something there (Enter, w) use it.
function showThread(t) {
  if (S.openThread !== t.id) openThread(t.id, { code: false });
  K.thread = t.id;
  if (!paneShown('right')) setPane('right', true);
}

export function toggleView() {
  withThread((t, c) => {
    const why = whyNoCode(t);
    if (why) return toast(why);
    showThread(t);
    c.toggleView();
  });
}

export function cycleFilter(d) {
  const ks = FILTERS.map((x) => x[0]);
  const i = (ks.indexOf(S.filter) + d + ks.length) % ks.length;
  setFilter(ks[i]);
  toast(`Threads: ${FILTERS[i][1]}`, '', null, { key: 'filter' });
  emit('status');
}

// The key presses the mode's button: a disabled one (no worktree to
// compare) toasts its tooltip. 'commits' focuses the graph (C).
export function compare(mode) {
  const b = $(`#compare button[data-mode="${mode === 'commits' ? 'worktree' : mode}"]`);
  if (b.disabled) return toast(tipText(b));
  if (mode === 'commits') return focusGraph();
  b.click(); // from the branch page it goes down to the files too
}

// --- windows --------------------------------------------------------------------------------

// The bookkeeping of entering a window, without touching the layout (a
// mouse click in a zone uses only this). follow: the tree cursor jumps to
// the diff cursor's file.
export function enterWin(w, { follow = true } = {}) {
  if (K.visual && w !== 'diff') exitVisual();
  L.win = w;
  // A control left focused in another window's zone (a row Tabbed to
  // before Enter went to the diff) would take the next Enter or Space.
  // A text box keeps its focus (r types in the thread zone from the diff).
  const ae = document.activeElement;
  const fw = winOf(ae);
  if (fw && fw !== w && !editable(ae)) ae.blur();
  applyLayout();
  if (w === 'tree') {
    if (follow && K.c) followTree(K.c);
    paintTree(follow); // Pointer entry must keep the clicked row under the pointer.
  }
  if (w === 'threads') {
    const list = visibleThreads(S);
    if (list.length && cursorIndex(list) < 0) {
      S.cursorId = list[0].id;
      renderPanel();
    }
  }
  emit('status');
}

// The keyboard way into a window: shows its pane when hidden and, while
// maximized, maximizes it instead. reveal: false leaves the layout alone.
export function setWin(w, { follow = true, reveal = true } = {}) {
  if (reveal) {
    if (PANE[w] && L.hidden[PANE[w]]) setPane(PANE[w], true);
    if (L.max && L.max !== w) setMax(w);
  }
  enterWin(w, { follow });
}

export function winStep(d) {
  if (S.surface !== 'code' && L.win === 'diff' && d < 0) return;
  const i = WIN_ORDER.indexOf(L.win);
  const j = clamp(i + d, 0, WIN_ORDER.length - 1);
  if (j !== i) setWin(WIN_ORDER[j]);
}

// --- motions by window -----------------------------------------------------------------------

export function down(n) {
  if (L.win === 'tree') return treeMove((b, i) => i + n);
  if (L.win === 'threads') return threadMove((l, i) => i + n);
  if (S.commits) return branchDown(n);
  if (S.structure) return structureMove((rows, i) => i + n);
  if (S.tab) return fileMove((list, i) => i + n, 66 * n);
  diffMove(rel(n));
}

export function halfPage(dir, n) {
  if (L.win === 'diff' && S.commits) return branchHalf(dir, n);
  if (L.win === 'diff' && (S.structure || S.tab)) {
    const pane = paneView($(S.structure ? '#st-browser' : '#center'));
    const row = document.querySelector(S.structure ? '#st-list .st-row' : '.fv-symbol');
    const step = dir * n * Math.max(1, Math.floor(pane.height / 2 / (row?.offsetHeight || 22)));
    return S.structure ? structureMove((rows, i) => i + step) : fileMove((list, i) => i + step, dir * n * pane.height / 2);
  }
  if (L.win === 'diff') return halfPageDiff(dir, n);
  // A constant step, so Ctrl-d then Ctrl-u comes back to the same row:
  // tree rows are all one height; thread rows are two or three lines, and
  // an open one heads its card, so the step counts full closed rows (the
  // tallest closed one).
  const rowH = L.win === 'tree'
    ? ($('#tree button') || {}).offsetHeight
    : Math.max(0, ...[...document.querySelectorAll('#convs .crow:not(.open)')].map((r) => r.offsetHeight));
  const pane = paneView($(L.win === 'tree' ? '#left-scroll' : '#right'));
  const per = rowH ? Math.max(1, Math.floor(pane.height / 2 / rowH)) : 10;
  down(dir * per * n);
}

export function edge(last, count, hadCount) {
  if (L.win === 'tree') return treeMove((b) => (hadCount ? count - 1 : last ? b.length - 1 : 0));
  if (L.win === 'threads') return threadMove((l) => (hadCount ? count - 1 : last ? l.length - 1 : 0));
  if (S.commits) return branchEdge(last, count, hadCount);
  if (S.structure) return structureMove((rows) => (hadCount ? count - 1 : last ? rows.length - 1 : 0));
  if (S.tab) return fileLine(hadCount ? count : last ? Infinity : 1);
  if (hadCount) return gotoLine(count);
  diffMove((rows) => (last ? rows.length - 1 : 0), last ? 'bottom' : 'top');
}

// Enter. Tree: open the row. List: go to the thread's code. Diff: on a
// thread's line open (or close) it in the panel, as a click on a tinted
// line does; on a header fold it.
export function enter() {
  if (L.win === 'tree') return treeOpen(true);
  if (L.win === 'threads') {
    const t = curThread();
    if (!t) return toast(noThreads() || 'No thread here.');
    const o = threadOrder().find((x) => x.t.id === t.id);
    setWin('diff');
    gotoThread(t, o ? o.f : null);
    return;
  }
  const row = curRow();
  // A large file's header loads it, before the thread it stands for.
  if (row && row.kind === 'file' && row.f.lazyBlocked && row.f.meta.large) return foldFile('open');
  const t = curThread();
  if (t) {
    // Close it only where it can be seen; a hidden panel shows it instead.
    if (S.openThread === t.id && paneShown('right')) openThread(null);
    else showThread(t);
    return;
  }
  if (!row) return toast(`${noRows()}.`);
  if (row.kind === 'folder') return foldFolder('toggle');
  if (row.kind === 'file') return foldFile('toggle');
}

export function escape() {
  if (K.help) return emit('help', false);
  if (K.visual) return exitVisual();
  if (S.draft) {
    if (!draftText().trim() || Date.now() - K.escArmed < 2000) {
      // The warning, when shown, gives way to what happened.
      if (K.escArmed) toast('Draft discarded.', '', null, { key: 'draft-esc' });
      K.escArmed = 0;
      closeDraft();
      return;
    }
    K.escArmed = Date.now();
    return toast('The draft has text: press Esc again to discard it.', '', null, { key: 'draft-esc' });
  }
  if (K.thread) {
    K.thread = null;
    return emit('status');
  }
  // Nothing left to leave here: up a level.
  if (S.surface === 'code') emit('up');
}
