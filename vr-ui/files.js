// The diff pane: one folder group per directory, one lazily rendered
// @pierre/diffs FileDiff per file. f.viewed / f.collapsed / d.collapsed are
// the state; renderFileHead / renderFolderHead write it to the DOM.

import { FileDiff, parseDiffFromFile, parsePatchFiles } from 'https://cdn.jsdelivr.net/npm/@pierre/diffs@1.6.4/+esm';
import { $, h, put, ltr, plural, keepFocus, retryBtn, LINE_H } from './dom.js';
import { baseName, dirOf, commonDir, dirLabel, annSide, rangeText, renamedFrom, LINK } from './fmt.js';
import { get } from './api.js';
import { S, store, viewedKey, viewedAtKey, foldKey, emit, effectiveStyle } from './state.js';
import { threadCounts, fileOfThread } from './model.js';
import { badge, fileStat, statusLetterEl, threadBadge } from './chips.js';
import { toast, toastError } from './toast.js';
import { diffQuery } from './data.js';
import { paintRanges, hot, tagAt, tagTarget, sideSpan, followLines, lineShown } from './ranges.js';
import { renderTree } from './tree.js';
import { card, openThread } from './panel.js';
import { openDraft, openTopDraft, closeDraft, retargetDraft, draftLinesFrom, wholeFileAnchor } from './composer.js';
import { shelve, unsentTexts } from './unsent.js';

let io = null;

// Placeholder height before a file renders: close enough that rendering
// files above a scroll target barely moves it.
function estimateHeight(meta, fd) {
  if (fd && fd.hunks) {
    let rows = 0;
    for (const hk of fd.hunks) rows += (effectiveStyle() === 'split' ? hk.splitLineCount : hk.unifiedLineCount) || 0;
    return Math.max(40, rows * LINE_H + (fd.hunks.length + 1) * 34);
  }
  const n = Math.min(meta.additions + meta.deletions + 8, 2000);
  return Math.max(60, n * LINE_H);
}

export function buildFiles(keepScroll) {
  emit('files-will-build'); // the key layer notes where its cursor is on screen
  const center = $('#files');
  const anchor = keepScroll ? scrollAnchor() : null;
  const old = new Map(S.files.map((f) => [f.meta.path, f]));
  if (io) io.disconnect();
  io = new IntersectionObserver(onIntersect, { root: $('#center'), rootMargin: '1200px 0px' });

  let parsed = [];
  try {
    parsed = parsePatchFiles(S.diff.patch || '').flatMap((p) => p.files);
  } catch (e) {
    console.error('parsePatchFiles failed', e);
    toastError('Could not parse the patch', e);
  }
  const byName = new Map();
  for (const fd of parsed) {
    const twin = byName.get(fd.name);
    byName.set(fd.name, twin && twin.name === fd.name ? joinTypeChange(twin, fd) : fd);
    if (fd.prevName && !byName.has(fd.prevName)) byName.set(fd.prevName, fd);
  }
  const files = [];
  S.byPath = new Map();
  S.diff.files.forEach((meta, i) => {
    const prev = old.get(meta.path);
    let f;
    if (prev && !prev.broken && prev.meta.hash && prev.meta.hash === meta.hash && prev.meta.status === meta.status && prev.diffStyle === effectiveStyle() && prev.base === S.diff.base) {
      f = prev;
      f.meta = meta;
      old.delete(meta.path);
      f.idx = i;
      f.sec.id = 'f' + i;
    } else {
      f = makeFile(meta, byName.get(meta.path) || null, i);
    }
    files.push(f);
    S.byPath.set(meta.path, f);
    if (meta.oldPath && meta.oldPath !== meta.path && !S.byPath.has(meta.oldPath)) S.byPath.set(meta.oldPath, f);
  });
  for (const f of old.values()) destroyFile(f);
  S.files = files;
  put(center, ...buildFolders(files));
  applySort();
  for (const f of files) {
    if (!f.rendered) io.observe(f.sec);
  }
  restoreScroll(anchor);
  remapDraft();
  renderTree();
  emit('files');
}

// What a Refresh keeps in place: the first file on screen, and where its
// section starts relative to the pane. Files above it that change height
// (a viewed file that changed and now shows) would move a raw scrollTop.
function scrollAnchor() {
  const c = $('#center');
  const top = c.getBoundingClientRect().top;
  const f = S.files.find((x) => x.sec.isConnected && x.sec.getBoundingClientRect().bottom > top);
  return { scrollTop: c.scrollTop, f, path: f && f.meta.path, offset: f ? f.sec.getBoundingClientRect().top - top : 0 };
}

// The anchor file's section goes back to the same offset. A file kept as
// it was lands exactly; one rebuilt (its diff changed) shows its header
// rather than a spot inside code that may no longer be there. With the
// anchor file gone, the old scrollTop. After this the browser's own
// scroll anchoring holds the place while files above render.
function restoreScroll(a) {
  const c = $('#center');
  if (!a) {
    c.scrollTop = 0;
    return;
  }
  const f = a.path && S.byPath.get(a.path);
  if (!f) {
    c.scrollTop = a.scrollTop;
    return;
  }
  const offset = f === a.f ? a.offset : Math.max(a.offset, 0);
  c.scrollTop += f.sec.getBoundingClientRect().top - c.getBoundingClientRect().top - offset;
}

// A type change (file <-> symlink) is two patch sections for one path, a
// deletion and an addition: diff their contents as one file, so both
// halves show (old lines on the old side, new on the new, as threads
// anchor them).
function joinTypeChange(a, b) {
  const text = (key) => [a, b].flatMap((fd) => fd[key]).join('');
  const fd = parseDiffFromFile({ name: a.name, contents: text('deletionLines') }, { name: b.name, contents: text('additionLines') });
  // Each half has its own mode (the deleted file's, the new one's): the
  // joined diff carries both, so the status says 'file → symlink'.
  return Object.assign(fd, { prevMode: a.mode, mode: b.mode });
}

// A rebuilt file is a new object, with a new diff: the draft follows its
// lines there (the same text, nearest its old place), or, when they are
// gone, stays open with its text, marked so it cannot post line numbers
// that now mean other code, until a later diff shows them again. A draft
// whose file left the diff closes; its
// text is kept to copy (unsent.js).
function remapDraft() {
  const d = S.draft;
  if (!d || !d.f || S.files.includes(d.f)) return;
  const nf = S.byPath.get(d.f.meta.path);
  if (!nf) {
    const typed = unsentTexts({ cards: [] });
    closeDraft();
    if (typed.length) shelve(typed, `${baseName(d.f.meta.path)} left the diff`);
    else toast('The file you were commenting on left the diff');
    return;
  }
  if (nf.rendered) paintRanges(nf);
  else renderFile(nf);
  if (d.top) return retargetDraft(nf, [d.start, d.end]); // line 1 stays line 1
  // A stale draft looks for its lines too, as they were when picked.
  const back = d.stale;
  const to = followLines(draftLinesFrom(d), nf, d.side, d.start, d.end);
  const moved = to && to[0] !== d.start;
  retargetDraft(nf, to);
  if (back && to) toast(`Your comment's lines are back, at L${rangeText(to)}`, '', null, { key: 'draft-moved' });
  else if (moved) toast(`Your comment's lines moved with their code, to L${rangeText(to)}`, '', null, { key: 'draft-moved' });
}

export function destroyFile(f) {
  try {
    if (f.inst) f.inst.cleanUp();
  } catch (e) {
    console.warn(e);
  }
  f.sec.remove();
}

// Why a file has no diff body: binary, or a patch without hunks (a pure
// rename, a mode change, an empty file). Large files are not empty: they
// load on request.
function emptyNote(meta, fd) {
  if (meta.binary) return 'Binary file';
  if (meta.large || (fd && fd.hunks && fd.hunks.length)) return null;
  if (meta.status === 'renamed') return 'Renamed, no content changes';
  if (meta.status === 'added' || meta.status === 'deleted') return 'Empty file';
  return 'Mode changed';
}

// A symlink's text is its target, which git stores without a newline:
// the "No newline at end of file" it prints says nothing about the link,
// so a symlink side drops the marker (a type change's too).
function quietLinkEof(fd) {
  const newLink = fd.type !== 'deleted' && fd.mode === LINK;
  const oldLink = fd.type === 'deleted' ? fd.mode === LINK : fd.type !== 'new' && (fd.prevMode || fd.mode) === LINK;
  for (const hk of fd.hunks) {
    if (newLink) hk.noEOFCRAdditions = false;
    if (oldLink) hk.noEOFCRDeletions = false;
  }
  return fd;
}

function makeFile(meta, fd, idx) {
  if (fd) quietLinkEof(fd);
  const f = { meta, fd, idx, inst: null, rendered: false, diffStyle: effectiveStyle(), base: S.diff.base, target: S.diff.target };
  const note = emptyNote(meta, fd);
  f.empty = !!note;
  f.emptyNote = note; // why it has no body: 'Binary file', 'Mode changed', ...
  f.viewed = !!store.get(viewedKey(f), false);
  // Viewed before, at another version of the file: it shows again, marked.
  const at = store.get(viewedAtKey(f), null);
  f.changedSinceViewed = !f.viewed && at != null && at !== (meta.hash || 'nohash');
  f.collapsed = f.viewed || f.empty;
  // Blurred after a click, so Space / Enter keep their key-layer meaning;
  // reached with Tab it keeps focus (Space / Enter toggle it: dispatch.js).
  const cb = h('input', { type: 'checkbox', onchange: () => { if (!cb.matches(':focus-visible')) cb.blur(); setViewed(f, cb.checked); } });
  f.viewedBox = cb;
  const renamed = renamedFrom(meta);
  f.countEl = h('span', { class: 'fthreads' });
  f.changedEl = h('span', { class: 'fchanged' }, badge('Changed since viewed', 'warning', { outline: true, title: 'You marked this file viewed; it has changed since, so it shows again' }));
  const top = wholeFileAnchor(f);
  f.head = h('div', { class: 'fhead' },
    f.toggleBtn = h('button', { class: 'ftoggle', type: 'button', onclick: () => toggleCollapsed(f), style: f.empty ? 'visibility:hidden' : null, tabindex: f.empty ? '-1' : null, 'aria-hidden': f.empty ? 'true' : null }, h('span', { class: 'chev' })),
    statusLetterEl(meta, fd),
    // The name and what is said about it, on one line that wraps: an
    // extra that would cut the name wraps onto a hidden second line, the
    // last (the note) first; the old path and the directory take only the
    // room left over (style.css .fmain).
    h('span', { class: 'fmain', title: renamed ? `${meta.oldPath} → ${meta.path}` : meta.path },
      renamed ? h('span', { class: 'old' }, ltr(meta.oldPath + ' → ')) : null,
      h('span', { class: 'dir' }, ltr(meta.path.includes('/') ? meta.path.slice(0, meta.path.lastIndexOf('/') + 1) : '')),
      h('b', { class: 'fname' }, baseName(meta.path)),
      fileStat(meta),
      f.countEl,
      f.changedEl,
      note ? h('span', { class: 'fnote' }, note) : null),
    top ? h('button', {
      class: 'btn sm ghost fcomment',
      title: top.side === 'deletions' ? 'Comment on the top of the file (line 1 of the old version)' : 'Comment on the top of the file (line 1)',
      onclick: () => openTopDraft(f),
    }, h('span', { class: 'plus', 'aria-hidden': 'true' }, '+'), h('span', { class: 'fcomment-t' }, ' Comment')) : null,
    h('label', { class: 'viewed-toggle' }, cb, ' Viewed'));
  f.body = h('div', { class: 'fbody', style: `min-height:${estimateHeight(meta, fd)}px` });
  // Binary and empty patches have no body at all: the header note says why.
  f.sec = h('section', { class: 'file' + (f.empty ? ' empty' : ''), id: 'f' + idx, dataset: { path: meta.path } }, f.head, f.empty ? null : f.body);
  renderFileHead(f);
  if (f.empty) {
    f.rendered = true;
    f.lazyBlocked = true;
  } else if (meta.large) {
    f.body.style.minHeight = '';
    put(f.body, h('div', { class: 'placeholder' }, 'Large or generated file: diff hidden. ',
      h('button', { class: 'btn sm', onclick: () => loadLarge(f) }, 'Load diff')));
    f.lazyBlocked = true;
  }
  return f;
}

// Writes f.viewed / f.collapsed to the file's section and checkbox.
function renderFileHead(f) {
  f.sec.classList.toggle('collapsed', !!f.collapsed);
  f.sec.classList.toggle('is-viewed', !!f.viewed);
  f.viewedBox.checked = !!f.viewed;
  f.changedEl.hidden = !f.changedSinceViewed;
  f.toggleBtn.setAttribute('aria-expanded', String(!f.collapsed));
  f.toggleBtn.title = `${f.collapsed ? 'Expand' : 'Collapse'} ${baseName(f.meta.path)}`;
  f.toggleBtn.setAttribute('aria-label', f.toggleBtn.title);
}

// A large file's diff, on request (its Load diff button, or za / zo /
// Enter on its header); one request at a time.
export async function loadLarge(f) {
  if (f.loading || !f.lazyBlocked) return;
  f.loading = true;
  put(f.body, h('div', { class: 'placeholder' }, 'Loading…'));
  f.broken = false;
  try {
    const d = await get('/api/diff', diffQuery({ path: f.meta.path }));
    const fd = parsePatchFiles(d.patch || '').flatMap((p) => p.files)[0];
    if (!fd) throw new Error('empty patch');
    f.fd = fd;
    f.lazyBlocked = false;
    put(f.body);
    renderFile(f);
    // Its threads were ghosts while it was blocked: place and tint them now.
    placeThreads();
    renderTree();
  } catch (e) {
    // Still blocked: the retry is the same button; a Refresh rebuilds it.
    f.broken = true;
    put(f.body, h('div', { class: 'placeholder' },
      h('span', { class: 'err' }, `Could not load the diff: ${e.message}. `),
      retryBtn(() => loadLarge(f))));
  } finally {
    f.loading = false;
  }
}

// The viewed mark is per version (viewedKey); viewedAtKey remembers which
// version, so a later one can say it changed since.
export function setViewed(f, v, quiet) {
  const was = store.get(viewedAtKey(f), null);
  if (was != null) store.del(viewedKey(f, was));
  if (v) {
    store.set(viewedKey(f), 1);
    store.set(viewedAtKey(f), f.meta.hash || 'nohash');
  } else {
    store.del(viewedKey(f));
    store.del(viewedAtKey(f));
  }
  f.viewed = v;
  f.changedSinceViewed = false;
  f.collapsed = v || f.empty;
  renderFileHead(f);
  if (f.folder) renderFolderHead(f.folder);
  if (quiet) return;
  if (v) {
    // Keep the header in view when collapsing from below.
    const c = $('#center');
    if (f.sec.offsetTop < c.scrollTop) f.sec.scrollIntoView({ block: 'start' });
  }
  applySort();
  renderTree();
}

// Fold or unfold a file; unfolding renders it (render: false leaves that to
// the intersection observer, for unfolding many at once).
export function setCollapsed(f, c, { render = true } = {}) {
  f.collapsed = c || f.empty;
  renderFileHead(f);
  emit('fold', f);
  if (!c && render) renderFile(f);
}

function toggleCollapsed(f) {
  setCollapsed(f, !f.collapsed);
}

function onIntersect(entries) {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const f = S.files.find((x) => x.sec === e.target);
    if (f) renderFile(f);
  }
}

export function renderFile(f) {
  if (f.rendered || !f.fd || f.lazyBlocked) return;
  f.rendered = true;
  if (io) io.unobserve(f.sec);
  const diffInfo = { base: S.diff.base, target: S.diff.target };
  const opts = {
    diffStyle: f.diffStyle,
    lineDiffType: 'word-alt',
    themeType: 'system',
    theme: { dark: 'github-dark-dimmed', light: 'github-light-high-contrast' },
    overflow: 'scroll',
    disableFileHeader: true,
    hunkSeparators: 'line-info',
    enableLineSelection: true,
    enableGutterUtility: true,
    lineHoverHighlight: 'both',
    onGutterUtilityClick: (range) => onRange(f, range),
    // A redraw by the library itself (an expansion of unchanged lines,
    // from its buttons or ze / zE, or a unified / split switch) ends where
    // every render does; the first one renderFile handles below.
    onPostRender: (el, inst, phase) => {
      if (phase === 'update' && inst === f.inst) afterFileRender(f);
    },
    onLineSelectionEnd: (range) => onRange(f, range),
    loadDiffFiles: async (fd) => {
      let o, n;
      try {
        [o, n] = await Promise.all([
          fd.type === 'new' ? null : get('/api/file', { wt: S.wt, rev: diffInfo.base, path: fd.prevName || fd.name }),
          fd.type === 'deleted' ? null : get('/api/file', { wt: S.wt, rev: diffInfo.target, path: fd.name }),
        ]);
      } catch (e) {
        contextFailed(f, e);
        return null; // the instance it was for is gone: the library drops it
      }
      dismissBanner(f);
      return {
        oldFile: { name: fd.prevName || fd.name, contents: o ? o.text : '' },
        newFile: { name: fd.name, contents: n ? n.text : '' },
      };
    },
  };
  try {
    f.inst = new FileDiff(opts);
    f.inst.render({ fileDiff: f.fd, containerWrapper: f.body });
    if (!f.clickWired) {
      f.clickWired = true;
      f.body.addEventListener('click', (e) => onCodeClick(f, e));
      // Capture phase: runs before the library's own gutter handlers inside
      // the shadow root, so a click on a T-NNN tag doesn't start a comment.
      for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        f.body.addEventListener(t, (e) => onTagPointer(f, e), true);
      }
    }
    f.body.style.minHeight = '';
    afterFileRender(f);
  } catch (e) {
    console.error('render failed', f.meta.path, e);
    f.broken = true; // a Refresh rebuilds it
    put(f.body, h('div', { class: 'placeholder err' }, 'Render failed: ' + e.message));
  }
}

// Show hidden unchanged lines: [index, direction, count?] per gap, as
// the library's hunk-separator buttons do (count: their step when
// omitted). keys/cursor.js expandAtCursor picks the gaps (ranges.fileGaps).
export function expandGaps(f, list) {
  for (const [index, dir, count] of list) f.inst.expandHunk(index, dir, count);
}

// Expanding unchanged lines needs both whole files; when /api/file fails
// the library would expand over empty contents. Draw the file afresh
// instead (its diff intact, the expansion undone) and say why above it;
// expanding again retries.
function contextFailed(f, e) {
  if (!S.files.includes(f)) return;
  try {
    if (f.inst) f.inst.cleanUp();
  } catch (err) {
    console.warn(err);
  }
  f.inst = null;
  f.rendered = false;
  put(f.body);
  renderFile(f);
  dismissBanner(f);
  f.noteEl = h('div', { class: 'fbanner', role: 'alert' },
    h('span', null, `Could not load the unchanged lines: ${e.message}. Expand again to retry.`),
    h('button', { class: 'btn sm ghost', onclick: () => dismissBanner(f) }, 'Dismiss'));
  f.sec.insertBefore(f.noteEl, f.body);
}

function dismissBanner(f) {
  if (f.noteEl) f.noteEl.remove();
  f.noteEl = null;
}

// After the library (re)drew a file (first render, a unified/split switch,
// a large file loaded): tint its ranges (paintRanges re-appends the <style>
// to a possibly new shadow root), tell the key layer to re-apply its selection.
// Every render path ends here.
export function afterFileRender(f) {
  if (!f.inst) return;
  paintRanges(f);
  emit('file-rendered', f);
}

// Placeholder heights depend on the diff style: recompute them for files
// not rendered yet.
export function resetEstimates() {
  for (const f of S.files) {
    if (!f.rendered && !f.lazyBlocked) f.body.style.minHeight = `${estimateHeight(f.meta, f.fd)}px`;
  }
}

// A line selection (drag, or the gutter +) opens the composer on it. A
// drag across sides (deleted lines into added ones) comments on the end
// side's part of it, and the selection shown is trimmed to match.
function onRange(f, range) {
  if (!range) return;
  const side = range.endSide || range.side || 'additions';
  let start = Math.min(range.start, range.end), end = Math.max(range.start, range.end);
  if ((range.side || side) !== side) {
    [start, end] = sideSpan(f, { side: range.side, line: range.start }, { side, line: range.end }, side) || [range.end, range.end];
    try {
      f.inst.setSelectedLines({ start, side, end, endSide: side }, { notify: false });
    } catch { /* the draft's own tint still shows it */ }
  }
  emit('mouse-line', f, side, end);
  openDraft(f, side, start, end);
}

// Whether the diff shows a line: in a hunk, or in unchanged lines expanded
// next to one (the rows the key cursor walks).
function lineVisible(f, side, line) {
  if (!f.fd) return false;
  return line === 0 || lineShown(f, side, line);
}

// Threads show in the panel only. For the keyboard and the line tints each
// file still knows its threads: `threads` start on a line the diff shows
// (its tag goes there; a range running into folded context is tinted as
// far as it shows),
// `ghostList` are in the file but off the shown lines (or not found).
// card.place: 'diff' | 'ghost' | 'panel' (file not in this diff, or the
// thread is on uncommitted lines and this view shows commits) |
// 'unplaced' (no diff loaded).
export function placeThreads() {
  for (const f of S.files) {
    f.threads = [];
    f.ghostList = [];
  }
  S.panelOnly = [];
  const placed = new Map([...S.cards].map(([tid, c]) => [tid, c.place]));
  for (const th of S.threads) {
    const c = card(th.id);
    const a = th.anchor || {};
    const f = fileOfThread(S, th);
    if (!f) {
      S.panelOnly.push(th);
      // Without a diff (it failed to load) nothing is known to be outside it.
      c.place = S.diff ? 'panel' : 'unplaced';
      continue;
    }
    const side = annSide(th.side);
    if (a.state === 'outdated' || !a.lines || !lineVisible(f, side, a.lines[0]) || !f.fd || f.lazyBlocked) {
      f.ghostList.push(th);
      c.place = 'ghost';
      continue;
    }
    f.threads.push(th);
    c.place = 'diff';
  }
  // The card says 'not in this diff' too.
  for (const th of S.threads) {
    const c = S.cards.get(th.id);
    if (c && c.th && placed.get(th.id) !== c.place) c.renderWarn();
  }
  for (const f of S.files) {
    const { open, mine, total } = threadCounts([...f.threads, ...f.ghostList]);
    put(f.countEl, threadBadge({ open, mine, total }));
    paintRanges(f);
  }
}

// A press on a T-NNN tag in the gutter opens its thread, and nothing else
// sees the press (no line selection, no draft).
function onTagPointer(f, e) {
  if (e.button !== 0) return;
  const l = tagAt(f, e);
  if (!l) return;
  e.stopPropagation();
  e.preventDefault();
  if (e.type === 'click') openThread(tagTarget(l), { code: false });
}

// A click on a commented line opens its thread in the panel (a drag that
// selected text, or a click on the line numbers, which starts a comment, doesn't).
function onCodeClick(f, e) {
  const sel = window.getSelection && String(window.getSelection() || '');
  if (sel.trim()) return;
  let lineEl = null, side = null;
  for (const n of e.composedPath()) {
    if (!(n instanceof Element)) continue;
    if (n.hasAttribute('data-column-number')) return;
    if (!lineEl && n.hasAttribute('data-line')) lineEl = n;
    if (n.hasAttribute('data-deletions')) side = 'deletions';
    else if (n.hasAttribute('data-additions')) side = 'additions';
  }
  if (!lineEl) return;
  const type = lineEl.getAttribute('data-line-type');
  const ln = +lineEl.getAttribute('data-line');
  const alt = +lineEl.getAttribute('data-alt-line');
  // Only what paintRanges tints is clickable: open threads, plus the open
  // or hot one. Plain-looking code never opens a resolved thread.
  const tinted = (t) => t.status === 'open' || t.id === S.openThread || t.id === (hot.mouse || hot.key);
  const hits = (f.threads || []).filter((t) => {
    const ls = t.anchor && t.anchor.lines;
    if (!ls || !tinted(t)) return false;
    const ts = annSide(t.side);
    let n = ln;
    if (side) {
      if (side !== ts) return false;
    } else if (ts === 'deletions') {
      if (type === 'context') n = alt;
      else if (type !== 'change-deletion') return false;
    } else if (type === 'change-deletion') return false;
    return ls[0] <= n && n <= ls[1];
  });
  if (!hits.length) return;
  const open = hits.filter((t) => t.status === 'open');
  const t = (open.length ? open : hits)[0];
  openThread(t.id, { code: false });
}

// Expand the folder (and file) holding f, so something inside can be shown.
export function revealFile(f) {
  if (f.folder && f.folder.collapsed) toggleFolder(f.folder, false);
  f.collapsed = !!f.empty;
  renderFileHead(f);
  emit('fold', f);
}

export function scrollToFile(f) {
  revealFile(f);
  renderFile(f);
  f.sec.scrollIntoView({ block: 'start' });
}

// --- folders: one collapsible group per directory ---------------------------------

function buildFolders(files) {
  const groups = new Map();
  for (const f of files) {
    const dir = dirOf(f.meta.path);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(f);
  }
  S.folders = new Map();
  S.commonDir = commonDir([...groups.keys()]);
  const els = [];
  for (const [dir, fs] of groups) {
    const d = { dir, files: fs, collapsed: !!store.get(foldKey(dir), false) };
    d.threadsEl = h('span', { class: 'fthreads' });
    d.viewedEl = h('span', { class: 'dviewed' });
    d.head = h('div', { class: 'dhead', onclick: (e) => { if (!e.composedPath().includes(d.viewedEl)) toggleFolder(d); } }, // (the clicked button may be gone by now)
      // The header's click (any spot but the viewed control) folds; the
      // button is its keyboard and screen-reader handle.
      d.toggleBtn = h('button', { class: 'ftoggle', type: 'button' }, h('span', { class: 'chev' })),
      h('span', { class: 'dpath', title: `${dir || '/'} · ${plural(fs.length, 'file')}` }, ...dirLabel(dir, S.commonDir)),
      d.threadsEl,
      h('span', { class: 'grow' }),
      d.viewedEl);
    d.el = h('div', { class: 'folder', dataset: { dir } }, d.head, ...fs.map((f) => f.sec));
    renderFolderHead(d);
    for (const f of fs) f.folder = d;
    S.folders.set(dir, d);
    els.push(d.el);
  }
  updateFolderCounts();
  return els;
}

// Writes d.collapsed and the folder's viewed control (an action while some
// files are unviewed; a state plus Undo once all are).
function renderFolderHead(d) {
  d.el.classList.toggle('collapsed', !!d.collapsed);
  d.toggleBtn.setAttribute('aria-expanded', String(!d.collapsed));
  d.toggleBtn.setAttribute('aria-label', `${d.collapsed ? 'Expand' : 'Collapse'} folder ${d.dir || '/'}`);
  const all = d.files.every((f) => f.viewed);
  if (d.allViewed === all) return;
  d.allViewed = all;
  put(d.viewedEl, all
    ? [h('span', { class: 'muted small' }, '✓ All viewed'),
      h('button', { class: 'btn sm ghost', title: 'Mark every file in this folder not viewed', onclick: () => folderViewed(d) }, 'Undo')]
    : h('button', { class: 'btn sm ghost', title: 'Mark every file in this folder viewed', onclick: () => folderViewed(d) }, 'Mark all viewed'));
}

export function toggleFolder(d, collapsed) {
  const c = collapsed === undefined ? !d.collapsed : collapsed;
  d.collapsed = c;
  renderFolderHead(d);
  if (c) store.set(foldKey(d.dir), 1);
  else store.del(foldKey(d.dir));
  if (c) {
    const center = $('#center');
    if (d.el.offsetTop < center.scrollTop) d.el.scrollIntoView({ block: 'start' });
  }
  renderTree();
}

// Mark every file viewed when any is not; otherwise unmark them all.
export function folderViewed(d) {
  const mark = d.files.some((f) => !f.viewed);
  for (const f of d.files) setViewed(f, mark, true);
  renderFolderHead(d);
  applySort();
  renderTree();
}

// Thread counts of a folder's files: all of them, or the ones given (the
// tree's folder row passes the files its filter shows).
export function folderCounts(d, files = d.files) {
  return threadCounts(files.flatMap((f) => [...(f.threads || []), ...(f.ghostList || [])]));
}

export function updateFolderCounts() {
  if (!S.folders) return;
  for (const d of S.folders.values()) {
    put(d.threadsEl, threadBadge(folderCounts(d)));
  }
}

// --- sort: A-Z, or files not yet viewed first ---------------------------------

export function setSort(mode) {
  S.sort = mode;
  store.set('sort', mode);
  applySort();
  renderTree();
  emit('repaint');
}

// Reorders S.folders, each folder's files, S.files and the DOM to match.
// Nodes move only when out of place: moving a diffs-container re-attaches it.
function applySort() {
  if (!S.folders) return;
  const viewedLast = S.sort === 'viewed';
  const isV = (f) => (f.viewed ? 1 : 0);
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const ds = [...S.folders.values()];
  for (const d of ds) d.files.sort((a, b) => (viewedLast ? isV(a) - isV(b) : 0) || cmp(a.meta.path, b.meta.path));
  const allV = (d) => (d.files.every(isV) ? 1 : 0);
  ds.sort((a, b) => (viewedLast ? allV(a) - allV(b) : 0) || cmp(a.dir, b.dir));
  S.folders = new Map(ds.map((d) => [d.dir, d]));
  S.files = ds.flatMap((d) => d.files);
  const box = $('#files');
  // Moving a node blurs what is focused inside it (a Viewed checkbox
  // toggled from the keyboard): keepFocus gives it back.
  keepFocus(() => ds.forEach((d, i) => {
    if (box.children[i] !== d.el) box.insertBefore(d.el, box.children[i] || null);
    d.files.forEach((f, j) => {
      const at = d.el.children[j + 1]; // after the folder header
      if (at !== f.sec) d.el.insertBefore(f.sec, at || null);
    });
  }));
  const btn = $('#sort');
  if (btn) {
    btn.textContent = viewedLast ? 'Unviewed first' : 'A–Z';
    btn.title = viewedLast ? 'Sorted: files not yet viewed first (click: A–Z)' : 'Sorted A–Z (click: files not yet viewed first)';
  }
}
