// The diff window: its rows (folder headers, file headers and diff lines,
// both sides in unified order), the cursor over them, scrolling, motions,
// folds, viewed, visual mode, comment and yank.

import { $, clamp, copyText, paneView, LINE_H as ROW_H } from '../dom.js';
import { lineKey, locText, dirText } from '../fmt.js';
import { S, emit } from '../state.js';
import { fallbackIndex } from '../viewfilter.js';
import { threadLoc } from '../model.js';
import { toast } from '../toast.js';
import { renderFile, setCollapsed, toggleFolder, foldFolders, setViewed, folderViewed, loadLarge, expandGaps, shows, focusOn } from '../files.js';
import { oneFile } from '../fileview.js';
import { renderTree } from '../tree.js';
import { lineEl, shadowOf, fileLineRows, fileGaps, sideLine } from '../ranges.js';
import { openDraft, openTopDraft, focusDraft } from '../composer.js';
import { K, L } from './state.js';
import { followTree, paintTree, treeButtons, treeIndex, treeTarget, treeFallback, withThread } from './lists.js';

// --- rows -------------------------------------------------------------------------

// The row list is cached; index.js marks it dirty on every bus event that
// can change it (files, tree, fold, file-rendered, threads, repaint), and
// the folds below mark it themselves.
let rowCache = null;
export function invalidateRows() {
  rowCache = null;
}

// Files the view filter hides have no rows, nor do folders whose files
// it all hides.
export function diffRows() {
  if (rowCache) return rowCache;
  const rows = [];
  for (const d of S.folders ? S.folders.values() : []) {
    if (!d.files.some(shows)) continue;
    if (!d.head.hidden && !oneFile()) rows.push({ kind: 'folder', d, key: 'd:' + d.dir });
    if (d.collapsed) continue;
    for (const f of d.files) {
      if (!shows(f)) continue;
      rows.push({ kind: 'file', f, d, key: 'f:' + f.meta.path });
      if (f.collapsed || !f.fd || f.lazyBlocked) continue;
      for (const r of fileLineRows(f)) rows.push(r);
    }
  }
  rowCache = rows;
  return rows;
}

// Index of the cursor in rows; a cursor whose row vanished (fold, reload)
// falls back to the nearest line in its file, then the file, then the folder.
export function locate(rows) {
  const c = K.c;
  if (!c) return rows.length ? 0 : -1;
  let i = rows.findIndex((r) => r.key === c.key);
  if (i >= 0) return i;
  if (c.kind === 'line') {
    let best = -1, dist = Infinity;
    rows.forEach((r, j) => {
      if (r.kind === 'line' && r.f.meta.path === c.path && Math.abs(r.line - c.line) < dist) { best = j; dist = Math.abs(r.line - c.line); }
    });
    if (best >= 0) return best;
  }
  if (c.path) { i = rows.findIndex((r) => r.key === 'f:' + c.path); if (i >= 0) return i; }
  if (c.dir != null) { i = rows.findIndex((r) => r.key === 'd:' + c.dir); if (i >= 0) return i; }
  return rows.length ? 0 : -1;
}

export function curRow() {
  const rows = diffRows();
  const i = locate(rows);
  return i >= 0 ? rows[i] : null;
}

// Why the diff window has no row for a key to act on (the status line
// shows it too): no diff loaded (loading, failed, gone), or an empty one.
export function noRows() {
  return S.diff ? 'No changes in this view' : 'No diff loaded';
}

// The cursor's row for a verb; none toasts why (treeTarget's twin).
function diffTarget() {
  const row = curRow();
  if (!row) toast(`${noRows()}.`);
  return row;
}

function refOf(row) {
  return {
    key: row.key, kind: row.kind,
    path: row.f ? row.f.meta.path : null,
    dir: row.d ? row.d.dir : row.f && row.f.folder ? row.f.folder.dir : null,
    side: row.side, line: row.line,
  };
}

export const fileRow = (f) => diffRows().find((r) => r.key === 'f:' + f.meta.path);

// --- painting -------------------------------------------------------------------------

// A diff line shows the cursor as the library's line selection; a folder or
// file header gets .kcur.
let paintedHead = null, paintedFile = null;

// The lines the cursor selects: its own line, or in visual mode every line
// between the anchor and the cursor on the anchor's side (a comment anchors
// to one side) and in its block (no hidden lines inside a selection:
// diffMove stops at them). What is highlighted is what c comments on and y
// yanks.
export function selRange(row) {
  if (K.visual && K.vis && K.vis.path === row.f.meta.path) {
    const rows = fileLineRows(row.f);
    const a = rows.findIndex((r) => r.key === K.vis.key), b = rows.findIndex((r) => r.key === row.key);
    const side = K.vis.side;
    const lines = a < 0 || b < 0 ? [] : rows.slice(Math.min(a, b), Math.max(a, b) + 1)
      .filter((r) => r.run === rows[a].run).map((r) => sideLine(r, side)).filter((n) => n != null);
    if (lines.length) {
      const start = Math.min(...lines), end = Math.max(...lines);
      return { start, side, end, endSide: side };
    }
  }
  return { start: row.line, side: row.side, end: row.line, endSide: row.side };
}

function clearSel(f) {
  if (f && f.inst) {
    try { f.inst.setSelectedLines(null, { notify: false }); } catch { /* ignore */ }
  }
}

function selectLines(row) {
  try { row.f.inst.setSelectedLines(selRange(row), { notify: false }); } catch { /* ignore */ }
  paintedFile = row.f;
}

export function paint(row, scroll) {
  if (paintedHead) paintedHead.classList.remove('kcur');
  paintedHead = null;
  if (!row) return;
  const f = row.kind === 'line' ? row.f : null;
  if (paintedFile && paintedFile !== f) clearSel(paintedFile);
  paintedFile = null;
  if (row.kind === 'folder' || row.kind === 'file') {
    paintedHead = row.kind === 'folder' ? row.d.head : row.f.head;
    paintedHead.classList.add('kcur');
  } else {
    if (!f.rendered) renderFile(f);
    if (f.inst) selectLines(row);
  }
  if (scroll) scrollTo(row, scroll);
  // In the files window the tree cursor is the keys' own: a repaint of the
  // diff (a fold, a draft, a rebuilt list) leaves it where it is.
  if (K.c && L.win !== 'tree') followTree(K.c);
}

// The file list was rebuilt: clear the old marks (when still in the page)
// and forget them.
export function dropPainted() {
  if (paintedFile && paintedFile.sec && paintedFile.sec.isConnected) clearSel(paintedFile);
  if (paintedHead) paintedHead.classList.remove('kcur');
  paintedHead = paintedFile = null;
}

// A file (re)rendered: re-apply the cursor's selection if it is in it.
export function onFileRendered(f) {
  if (!K.c || K.c.kind !== 'line' || K.c.path !== f.meta.path || !f.inst) return;
  const row = curRow();
  if (row && row.kind === 'line' && row.f === f) selectLines(row);
}

// A mouse selection in the diff moves the cursor there (the library
// already highlights the range).
export function onMouseLine(f, side, line) {
  if (paintedFile && paintedFile !== f) clearSel(paintedFile);
  if (paintedHead) paintedHead.classList.remove('kcur');
  paintedHead = null;
  paintedFile = f;
  K.visual = false;
  K.vis = null;
  K.c = { key: lineKey(f.meta.path, side, line), kind: 'line', path: f.meta.path, dir: f.folder ? f.folder.dir : null, side, line };
  K.thread = null;
  followTree(K.c);
}

// --- scrolling ------------------------------------------------------------------------

function rowEl(row) {
  if (!row) return null;
  if (row.kind === 'folder') return row.d.head;
  if (row.kind === 'file') return row.f.head;
  return lineEl(row.f, row.side, row.line);
}

// What to measure for scrolling: headers are sticky, so their section.
function targetEl(row) {
  if (row.kind === 'folder') return row.d.el;
  if (row.kind === 'file') return row.f.sec;
  return lineEl(row.f, row.side, row.line);
}

const dheadH = () => parseFloat(getComputedStyle(document.body).getPropertyValue('--h-dhead')) || 0;

function stickyTop(row) {
  if (row.kind === 'folder') return 0;
  if (row.kind === 'file') return dheadH();
  return dheadH() + (row.f.head.offsetHeight || 36);
}

// Scroll with a vim-like scrolloff; far jumps land centered.
export function scrollTo(row, how, tries = 0) {
  const target = targetEl(row);
  if (!target) {
    if (tries < 20) requestAnimationFrame(() => scrollTo(row, how, tries + 1));
    return;
  }
  const cr = paneView($('#center')), r = target.getBoundingClientRect();
  const top = cr.top + stickyTop(row), bot = cr.bottom;
  const h1 = row.kind === 'line' ? r.height : Math.min(r.height, 48);
  const off = row.kind === 'line' ? 3 * ROW_H : 8;
  let d = 0;
  if (how === 'center' || (how === 'nearest' && (r.top > bot + cr.height || r.top + h1 < top - cr.height))) d = r.top + h1 / 2 - (top + (bot - top) / 2);
  else if (how === 'top') d = r.top - top - (row.kind === 'line' ? ROW_H : 0);
  else if (how === 'bottom') d = r.top + h1 - (bot - ROW_H);
  else if (r.top < top + off) d = r.top - (top + off);
  else if (r.top + h1 > bot - off - ROW_H) d = r.top + h1 - (bot - off - ROW_H);
  if (Math.abs(d) >= 1) cr.el.scrollBy({ top: d });
  // A file that just rendered keeps shifting while it lays out: settle once more.
  // Far jumps render files on the way, which shifts the layout: settle twice.
  if (tries < 50 && (tries > 0 || Math.abs(d) > cr.height)) setTimeout(() => scrollTo(row, how, 50 + tries), 150);
  else if (tries >= 50 && tries < 52 && Math.abs(d) >= 1) setTimeout(() => scrollTo(row, how, tries + 1), 150);
}

// Offset of a row from the top of the diff pane, or null when off screen.
export function screenOffset(row) {
  const el = row && targetEl(row);
  if (!el) return null;
  const cr = paneView($('#center')), r = el.getBoundingClientRect();
  if (r.height <= 0 || r.bottom <= cr.top || r.top >= cr.bottom) return null;
  return r.top - cr.top;
}

// Scroll so row sits off px below the top of the pane (it may still be
// rendering: retry a few frames).
export function scrollToOffset(row, off, tries = 0) {
  const el = targetEl(row);
  if (!el) {
    if (tries < 20) requestAnimationFrame(() => scrollToOffset(row, off, tries + 1));
    return;
  }
  const v = paneView($('#center'));
  const d = el.getBoundingClientRect().top - (v.top + off);
  if (Math.abs(d) >= 1) v.el.scrollBy({ top: d });
}

export function onScreen(row) {
  const el = rowEl(row);
  if (!el) return false;
  const cr = paneView($('#center')), r = el.getBoundingClientRect();
  return r.bottom > cr.top && r.top < cr.bottom && r.height > 0;
}

// The row under a point of the diff pane, for picking the cursor back up
// after the mouse wheel moved the view away from it.
function rowAt(y) {
  const cr = paneView($('#center'));
  const x = cr.left + Math.min(160, cr.width / 3);
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const dh = el.closest('.dhead');
  if (dh) return 'd:' + dh.parentElement.dataset.dir;
  const sec = el.closest('section.file');
  if (!sec) return null;
  const f = S.byPath.get(sec.dataset.path);
  const root = f && f.body && shadowOf(f);
  if (root) {
    const inner = root.elementFromPoint(x, y);
    const ln = inner && inner.closest('[data-line]');
    if (ln) {
      const side = ln.getAttribute('data-line-type') === 'change-deletion' ? 'deletions' : 'additions';
      return lineKey(sec.dataset.path, side, ln.getAttribute('data-line'));
    }
  }
  return 'f:' + sec.dataset.path;
}

// Follow the first visible file below the sticky folder header, including
// when the top of the pane falls in the space between two files.
export function fileInView() {
  const cr = paneView($('#center'));
  const y = cr.top + dheadH() + 8;
  for (const d of S.folders ? S.folders.values() : []) {
    if (d.collapsed || d.el.hidden) continue;
    for (const f of d.files) {
      if (!shows(f)) continue;
      const r = f.sec.getBoundingClientRect();
      if (r.top >= cr.bottom) return null;
      if (r.bottom > y) return f;
    }
  }
  return null;
}

// --- the cursor -----------------------------------------------------------------------

export function setCursor(row, { scroll = 'nearest', keepThread = false } = {}) {
  if (!row) return;
  K.c = refOf(row);
  if (!keepThread) K.thread = null;
  paint(row, scroll);
  emit('status');
}

export function repaint(scroll) {
  const row = curRow();
  if (row) K.c = refOf(row);
  paint(row, scroll || null);
  emit('status');
}

// ]f / [f: the next file. With one file on screen, that one takes its place.
export function stepFile(dir, n) {
  const path = oneFile();
  if (!path) return diffMove(seek(isFile, dir, n), 'top');
  const fs = S.files.filter((f) => !f.filtered);
  const at = fs.findIndex((f) => f.meta.path === path);
  const f = fs[at < 0 ? 0 : clamp(at + dir * n, 0, fs.length - 1)];
  if (!f || f.meta.path === path) return toast(dir > 0 ? 'This is the last file' : 'This is the first file', '', null, { key: 'step' });
  focusOn(f.meta.path, { push: false });
  setCursor(fileRow(f), { scroll: null });
}

// Before the view filter hides files (files.applyViewFilter): a cursor on
// a row about to go moves to the nearest row that stays (the next, else
// the one before), so it never jumps to the top. hides(f): f will hide.
export function filterFallback(hides) {
  const rows = diffRows();
  const keep = rows.map((r) => (r.kind === 'folder' ? r.d.files.some((f) => !hides(f)) : !hides(r.f)));
  const i = locate(rows);
  if (i >= 0 && !keep[i]) {
    const j = fallbackIndex(keep, i);
    if (j >= 0) {
      K.c = refOf(rows[j]);
      K.thread = null;
      paint(rows[j], null);
    }
  }
  treeFallback(hides);
}

// The element the view keeps in place while files hide or show above it
// (files.keepAnchor): the cursor's row, when on screen and it stays.
export function filterAnchor(stays) {
  const row = K.c ? curRow() : null;
  if (!row || !onScreen(row)) return null;
  if (row.kind === 'folder' ? !row.d.files.some(stays) : !stays(row.f)) return null;
  return targetEl(row);
}

// --- motions --------------------------------------------------------------------------

// fn(rows, i) -> new index. A relative fn (rel) starts from the row on
// screen when the cursor has scrolled out of view. scroll: as setCursor;
// null scrolls nothing.
export function diffMove(fn, scroll = 'nearest') {
  const rows = diffRows();
  if (!rows.length) return toast(`${noRows()}.`);
  let i = locate(rows);
  if (K.c && fn.relative && !onScreen(rows[i])) {
    const cr = paneView($('#center'));
    const key = rowAt(fn.relative > 0 ? cr.top + 100 : cr.bottom - 30);
    const j = key ? rows.findIndex((r) => r.key === key) : -1;
    if (j >= 0) i = j - Math.sign(fn.relative);
  }
  // null: no move (gotoLine found nothing); past either end clamps.
  let j = fn(rows, i);
  if (j == null) return;
  j = clamp(j, 0, rows.length - 1);
  if (K.visual) {
    // Visual mode stays inside the anchor's file and block, and on its side
    // (a comment anchors to one side): lines only on the other side are
    // skipped; context lines are on both. A block ends where lines are
    // hidden: a selection never takes in lines it doesn't show, so it
    // stops there, and says how to show them.
    const anchor = rows.find((r) => r.key === K.vis.key);
    const inFile = (r) => r.kind === 'line' && r.f.meta.path === K.vis.path;
    const ok = (r) => inFile(r) && (!anchor || r.run === anchor.run) && sideLine(r, K.vis.side) != null;
    const lines = rows.map((r, k) => (ok(r) ? k : -1)).filter((k) => k >= 0);
    if (lines.length) {
      const lo = lines[0], hi = lines[lines.length - 1];
      const beyond = j > hi ? rows.slice(hi + 1, j + 1) : j < lo ? rows.slice(j, lo) : [];
      if (anchor && beyond.some((r) => inFile(r) && r.run !== anchor.run)) {
        toast('The selection stops where lines are hidden: ze shows them.', '', null, { key: 'vis-gap' });
      }
      j = clamp(j, lo, hi);
      const d = j >= i ? 1 : -1;
      while (!ok(rows[j])) j += d;
    }
  }
  setCursor(rows[j], { scroll });
}

export const rel = (n) => Object.assign((rows, i) => i + n, { relative: n });

export function seek(pred, dir, count) {
  return (rows, i) => {
    let j = i;
    for (let k = 0; k < count; k++) {
      let x = j + dir;
      while (x >= 0 && x < rows.length && !pred(rows, x)) x += dir;
      if (x < 0 || x >= rows.length) break;
      j = x;
    }
    return j;
  };
}

// A 'hunk' for { and } is a block as shown: lines with no hidden ones
// between them (ranges.fileLineRows run), so expanded context joins it.
const prevLine = (rows, x) => (x > 0 && rows[x - 1].kind === 'line' && rows[x - 1].f === rows[x].f ? rows[x - 1] : null);
export const isHunk = (rows, x) => rows[x].kind === 'line' && (!prevLine(rows, x) || prevLine(rows, x).run !== rows[x].run);
export const isChange = (rows, x) => rows[x].kind === 'line' && rows[x].chg > 0 && (!prevLine(rows, x) || prevLine(rows, x).chg !== rows[x].chg);
const isFile = (rows, x) => rows[x].kind === 'file';
export const isFolder = (rows, x) => rows[x].kind === 'folder';

// {n}G / {n}gg: line n of the cursor's file, on its new side (a deleted
// file has only the old one). A line the diff doesn't show goes to the
// nearest one it does, and says so.
export function gotoLine(n) {
  let note = null;
  diffMove((rows, i) => {
    const f = rows[i] && rows[i].f;
    if (!f) {
      note = `${n}G goes to a line of the cursor's file; the cursor is on a folder.`;
      return null;
    }
    const mine = rows.map((r, j) => [r, j]).filter(([r]) => r.kind === 'line' && r.f === f);
    if (!mine.length) {
      note = f.empty ? noLines(f, 'to go to')
        : f.lazyBlocked && f.meta.large ? `${f.meta.path} shows no lines: its diff is hidden as large or generated (za loads it).`
          : `${f.meta.path} shows no lines${f.collapsed ? ' (it is closed: za opens it)' : ''}.`;
      return null;
    }
    const side = mine.some(([r]) => sideLine(r, 'additions') != null) ? 'additions' : 'deletions';
    let best = -1, bestLine = 0, dist = Infinity;
    for (const [r, j] of mine) {
      const ln = sideLine(r, side);
      if (ln != null && Math.abs(ln - n) < dist) { best = j; bestLine = ln; dist = Math.abs(ln - n); }
    }
    if (dist > 0) note = `Line ${n} is not in the diff of ${f.meta.path}; nearest shown: ${bestLine}.`;
    return best;
  }, 'center');
  if (note) toast(note);
}

// Why a file with no body (binary, empty, mode or rename only) has nothing
// for a key to act on: '<path> has no lines <what> (<the file's note>).'
const noLines = (f, what) => `${f.meta.path} has no lines ${what} (${f.emptyNote.toLowerCase()}).`;

// Ctrl-d / Ctrl-u: move half a page from where the view is (like j/k), and
// keep the cursor where it was on screen (centred when it was off screen).
export function halfPageDiff(dir, n) {
  const rowsPer = Math.max(1, Math.floor(paneView($('#center')).height / ROW_H / 2));
  const off = screenOffset(curRow());
  diffMove(rel(dir * rowsPer * n), null);
  const row = curRow();
  if (!row) return;
  if (off == null) scrollTo(row, 'center');
  else scrollToOffset(row, off);
}

// --- folds ----------------------------------------------------------------------------

export function foldFile(how) {
  const row = diffTarget();
  if (!row) return;
  if (row.kind === 'folder') return foldFolder(how);
  const f = row.f;
  if (f.empty) return toast(noLines(f, 'to show'));
  // A large file's diff is held back: opening it (za, zo, Enter) loads it,
  // as its Load diff button does.
  if (f.lazyBlocked && f.meta.large && how !== 'close') {
    if (f.collapsed) setCollapsed(f, false);
    loadLarge(f);
    return;
  }
  const open = how === 'toggle' ? f.collapsed : how === 'open';
  setCollapsed(f, !open);
  invalidateRows();
  if (!open) setCursor(fileRow(f));
  else repaint('nearest');
}

export function foldFolder(how) {
  const row = diffTarget();
  if (!row) return;
  const d = row.d || (row.f && row.f.folder);
  if (!d) return;
  const close = how === 'toggle' ? !d.collapsed : how === 'close';
  toggleFolder(d, close);
  invalidateRows();
  if (close) setCursor(diffRows().find((r) => r.key === 'd:' + d.dir));
  else repaint('nearest');
}

// zM: close every folder and every file not viewed. zR: open every folder
// and every file not viewed (viewed files stay shut). Files open without
// rendering; the diff renders them as they come into view.
// Files and folders the view filter hides stay as they are (and hidden).
export function foldAll(close) {
  const ds = S.folders ? [...S.folders.values()].filter((d) => d.files.some(shows)) : [];
  foldFolders(ds.filter((d) => !!d.collapsed !== close || !!d.treeShut !== close), close);
  for (const d of ds) {
    for (const f of d.files) if (shows(f) && !f.viewed && !f.empty && !!f.collapsed !== close) setCollapsed(f, close, { render: false });
  }
  renderTree();
  invalidateRows();
  repaint('nearest');
}

// --- hidden context -------------------------------------------------------------------

// ze: show the unchanged lines hidden next to the cursor's block, the gap
// above it and the one below, a step each (as the separators' buttons
// do); on a file header, or zE: every hidden line of the file. Expanding
// a patch loads the whole file first; the rows (and so j / k) follow once
// the library has redrawn it (files.js onPostRender).
export function expandAtCursor(all) {
  const row = diffTarget();
  if (!row) return;
  if (row.kind === 'folder') return toast('Hidden lines belong to a file: put the cursor on one.');
  const f = row.f;
  if (f.empty) return toast(noLines(f, 'to show'));
  if (f.lazyBlocked || f.collapsed || !f.fd) {
    return toast(f.lazyBlocked && f.meta.large ? `${f.meta.path} shows no lines: its diff is hidden as large or generated (za loads it).` : `${f.meta.path} is closed: za opens it.`);
  }
  if (!f.rendered) renderFile(f);
  if (!f.inst) return;
  const gaps = fileGaps(f);
  if (all || row.kind === 'file') {
    if (!gaps.length) return toast(`${f.meta.path} has no hidden lines.`);
    return expandGaps(f, gaps.map((g) => [g.index, 'both', g.hidden]));
  }
  // Below the block: the gap grows from its top; above it, from its bottom.
  const near = gaps.filter((g) => g.above === row.run || g.below === row.run);
  if (!near.length) return toast(gaps.length ? 'No lines are hidden next to this block; zE shows all of the file.' : `${f.meta.path} has no hidden lines.`);
  expandGaps(f, near.map((g) => [g.index, g.above === row.run ? 'up' : 'down']));
}

// --- viewed ---------------------------------------------------------------------------

function toggleViewed(f) {
  setViewed(f, !f.viewed);
  invalidateRows();
}

// x: marking a file viewed takes it out of the inbox at once (under Inbox
// it hides), so the cursor goes on to the next file still to read (the
// next one after it in path order; else any next file; else it stays, or
// falls back to the file before when its own row went). Unmarking stays.
export function viewedAtCursor() {
  if (L.win === 'tree') {
    const it = treeTarget();
    if (!it) return;
    const before = treeButtons();
    const i = treeIndex(before);
    const key = before[i] && before[i].dataset.k;
    if (it.file) toggleViewed(it.file);
    else if (it.dir) folderViewed(it.dir);
    invalidateRows();
    const btns = treeButtons();
    if (!btns.length) return;
    const here = btns.find((x) => x.dataset.k === key);
    const marked = it.file ? it.file.viewed : it.dir.files.every((f) => f.viewed);
    let nb = here;
    if (marked || !here) {
      // Rows the filter hid are gone: the row now at the old index is the next one.
      const from = here ? btns.indexOf(here) + 1 : i;
      const files = btns.slice(from).filter((x) => x.dataset.k.startsWith('f:'));
      nb = (marked && (files.find((x) => !x.classList.contains('is-viewed')) || files[0])) || here || btns[clamp(i - (here ? 0 : 1), 0, btns.length - 1)];
    }
    K.treeKey = nb.dataset.k;
    K.treeIdx = btns.indexOf(nb);
    paintTree(true);
    emit('status');
    return;
  }
  const row = diffTarget();
  if (!row) return;
  if (row.kind === 'folder') {
    folderViewed(row.d);
    invalidateRows();
    return repaint('nearest');
  }
  const f = row.f;
  // Found before toggling: the file's own row may hide.
  const rows = diffRows();
  const i = rows.findIndex((r) => r.key === 'f:' + f.meta.path);
  const after = rows.slice(i + 1).filter((r) => r.kind === 'file');
  const next = !f.viewed ? after.find((r) => !r.f.viewed) || after[0] || null : null;
  const prev = rows.slice(0, Math.max(i, 0)).reverse().find((r) => r.kind === 'file') || null;
  const at = S.focus;
  toggleViewed(f);
  if (S.focus !== at) return setCursor(diffRows()[0], { scroll: null }); // on to the next file
  setCursor(next || (f.filtered ? prev : rows[i]) || curRow(), { scroll: 'top' });
}

export function folderViewedAtCursor() {
  let d;
  if (L.win === 'tree') {
    const it = treeTarget();
    if (!it) return;
    d = it.dir || (it.file && it.file.folder);
  } else {
    const row = diffTarget();
    d = row && (row.d || (row.f && row.f.folder));
  }
  if (!d) return;
  folderViewed(d);
  invalidateRows();
  if (L.win === 'diff') repaint('nearest');
}

// --- visual, comment, yank --------------------------------------------------------------

// The selection to comment on or yank: exactly what selRange highlights.
export function visualRange() {
  const row = curRow();
  if (!row || row.kind !== 'line') return null;
  const r = selRange(row);
  return { f: row.f, side: r.side, start: r.start, end: r.end };
}

export function enterVisual() {
  if (L.win !== 'diff') return;
  const row = diffTarget();
  if (!row) return;
  if (row.kind !== 'line') return toast('Visual mode starts on a diff line.');
  if (K.visual) return exitVisual();
  K.visual = true;
  K.vis = refOf(row);
  repaint();
}

export function exitVisual() {
  K.visual = false;
  K.vis = null;
  repaint();
}

export function swapVisual() {
  if (!K.visual) return;
  const c = K.c;
  K.c = K.vis;
  K.vis = c;
  repaint('nearest');
}

const COMMENT_WHERE = 'Comments go on a line or a file.';

export function comment() {
  if (L.win === 'threads') return toast(COMMENT_WHERE);
  if (L.win === 'tree') {
    const it = treeTarget();
    if (it && it.file) return openTopDraft(it.file);
    if (it) toast(COMMENT_WHERE);
    return;
  }
  if (K.visual) {
    const r = visualRange();
    exitVisual();
    if (r) openDraft(r.f, r.side, r.start, r.end);
    return;
  }
  const row = diffTarget();
  if (!row) return;
  if (row.kind === 'folder') return toast(COMMENT_WHERE);
  if (row.kind === 'file') return openTopDraft(row.f);
  const d = S.draft;
  if (d && d.f === row.f && d.side === row.side && d.start <= row.line && row.line <= d.end) {
    if (focusDraft()) return;
  }
  openDraft(row.f, row.side, row.line, row.line);
}

// Yanked text is for pasting into code, a shell or a commit message:
// ranges use an ASCII hyphen (locText ascii), not the en dash shown.
function copy(text) {
  copyText(text).then((ok) => (ok ? toast(`Yanked ${text}`, 'ok') : toast('Copy failed', 'err')));
}

export const oldNew = (side) => (side === 'deletions' ? 'old' : 'new');

export function yank() {
  if (L.win === 'tree') {
    const it = treeTarget();
    if (it) copy(it.file ? it.file.meta.path : dirText(it.dir.dir));
    return;
  }
  if (L.win === 'threads') return withThread((t) => copy(`${locText(threadLoc(t), { full: true, old: true, ascii: true })} (${t.id})`));
  if (K.visual) {
    const r = visualRange();
    exitVisual();
    if (r) copy(locText({ path: r.f.meta.path, lines: [r.start, r.end], side: oldNew(r.side) }, { full: true, old: true, ascii: true }));
    return;
  }
  const row = diffTarget();
  if (!row) return;
  if (row.kind === 'folder') return copy(dirText(row.d.dir));
  if (row.kind === 'file') return copy(row.f.meta.path);
  copy(locText({ path: row.f.meta.path, lines: [row.line, row.line], side: oldNew(row.side) }, { full: true, old: true, ascii: true }));
}
