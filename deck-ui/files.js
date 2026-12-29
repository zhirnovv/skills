// The diff pane: one folder group per directory, one lazily rendered
// @pierre/diffs FileDiff per file. f.viewed / f.collapsed / d.collapsed are
// the state; renderFileHead / renderFolderHead write it to the DOM. A
// file's viewed state is derived (review.fileState) from its review and
// the seen map; marking writes keys (marks.writeKeys), then re-derives.
// The view filter (viewfilter.js: Inbox or All) hides files out of the
// inbox: applyViewFilter is the one place a section is hidden or shown
// (f.inbox, f.filtered, f.revealed). Files keep a stable path order.
// The user's own viewed marks go on an undo stack (undo.js: u, the
// 'Viewed …' toast's Undo).

import { FileDiff, parseDiffFromFile, parsePatchFiles } from 'https://cdn.jsdelivr.net/npm/@pierre/diffs@1.6.4/+esm';
import { $, h, icon, put, ltr, plural, retryBtn, paneView, LINE_H, setTip } from './dom.js';
import { baseName, dirOf, commonDir, dirLabel, annSide, rangeText, renamedFrom, LINK } from './fmt.js';
import { get } from './api.js';
import { S, store, isFolded, setFolded, migrateLegacyFolds, emit, on, effectiveStyle, effectiveOverflow, legacyViewed, dropLegacy, inFocus, writeUrl, diffQuery } from './state.js';
import { validFilter, wantsHidden, inInbox, inboxClear, clearNote, foldWhy } from './viewfilter.js';
import { createUndo, revertKeys, groupText, undoneText } from './undo.js';
import { fileState, keysOf, keysOfUnits, nodeState, dedupe, seenKey, adoptKeys } from './review.js';
import { writeKeys } from './marks.js';
import { threadCounts, fileOfThread } from './model.js';
import { badge, fileStat, statusLetterEl, threadBadge } from './chips.js';
import { toast, toastError, toastShown } from './toast.js';
import { renderCommits, graphUnits, nodeLabel, nextUnreadId, goNextUnread } from './graph.js';
import { paintRanges, hot, tagAt, tagTarget, sideSpan, followLines, lineShown } from './ranges.js';
import { renderTree, treeQuery } from './tree.js';
import { card, openThread } from './panel.js';
import { openDraft, openTopDraft, closeDraft, draftText, retargetDraft, draftLinesFrom, wholeFileAnchor } from './composer.js';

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
  // A file shown for its thread stays so through a reload of the same
  // view (a refresh, a refocus, a git change); a new view starts clean.
  const view = [S.wt, S.mode, S.from, S.to].join('\n');
  const sameView = S.filterView === view;
  S.filterView = view;
  if (!sameView) S.inboxClear = false;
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
  // A structure-only response carries paths. Release the previous view's
  // code, but don't construct diff components until Code is requested.
  const codeFiles = S.diff.structure ? [] : S.diff.files;
  codeFiles.forEach((meta, i) => {
    const prev = old.get(meta.path);
    let f;
    if (prev && !prev.broken && prev.meta.hash && prev.meta.hash === meta.hash && prev.meta.status === meta.status && prev.diffStyle === effectiveStyle() && prev.base === S.diff.base) {
      f = prev;
      f.meta = meta;
      old.delete(meta.path);
      f.idx = i;
      f.sec.id = 'f' + i;
      syncFile(f); // the same patch, maybe another review (a mark since)
    } else {
      f = makeFile(meta, byName.get(meta.path) || null, i);
      if (prev && sameView) carryFilter(prev, f);
    }
    if (!sameView) carryFilter(null, f);
    files.push(f);
    S.byPath.set(meta.path, f);
    if (meta.oldPath && meta.oldPath !== meta.path && !S.byPath.has(meta.oldPath)) S.byPath.set(meta.oldPath, f);
  });
  for (const f of old.values()) destroyFile(f);
  S.files = files;
  orderFiles(files);
  put(center, ...buildFolders(S.files));
  for (const f of files) {
    if (!f.rendered) io.observe(f.sec);
  }
  const moved = settleFocus(view);
  // Filtered before the scroll comes back, so it comes back to the
  // filtered layout.
  applyViewFilter({ anchor: false });
  if (moved) openFocus();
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
  const f = S.files.find((x) => shows(x) && x.sec.isConnected && x.sec.getBoundingClientRect().bottom > top);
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
  if (!f || !shows(f)) {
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
    const typed = draftText().trim();
    closeDraft({ keepText: true });
    if (typed) emit('drafts', { reveal: true });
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
  setState(f, fileState(meta.review, meta.path, S.seen));
  f.collapsed = f.viewed || f.empty;
  // Blurred after a click, so Space / Enter keep their key-layer meaning;
  // reached with Tab it keeps focus (Space / Enter toggle it: dispatch.js).
  // An indeterminate (partly viewed) box clicked marks all: the browser
  // has already made it checked.
  const cb = h('input', { type: 'checkbox', onchange: () => { if (!cb.matches(':focus-visible')) cb.blur(); setViewed(f, cb.checked); } });
  f.filtered = f.revealed = false;
  f.inbox = true;
  f.viewedBox = cb;
  const renamed = renamedFrom(meta);
  f.countEl = h('span', { class: 'fthreads' });
  f.changedEl = h('span', { class: 'fchanged' }, badge('Changed since viewed', 'warning', { outline: true, title: 'You viewed this change before at another version (an amend, a rebase, a new edit), so it shows again' }));
  f.partlyEl = h('span', { class: 'fchanged' }, f.partlyBadge = badge('Partly viewed', 'neutral', { outline: true }));
  f.revealedEl = h('span', { class: 'fchanged', hidden: true }, badge('outside inbox', 'neutral', { outline: true, title: 'Shown for its thread or a jump; the Inbox filter hides it otherwise' }));
  const top = wholeFileAnchor(f);
  f.head = h('div', { class: 'fhead' },
    f.toggleBtn = h('button', { class: 'ftoggle', type: 'button', 'data-action': 'file.toggle', onclick: () => toggleCollapsed(f), style: f.empty ? 'visibility:hidden' : null, tabindex: f.empty ? '-1' : null, 'aria-hidden': f.empty ? 'true' : null }, h('span', { class: 'chev' })),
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
      f.partlyEl,
      f.revealedEl,
      note ? h('span', { class: 'fnote' }, note) : null),
    top ? h('button', {
      class: 'btn sm ghost fcomment', 'data-action': 'comment',
      'aria-label': 'Comment on the file',
      dataset: { tip: top.side === 'deletions' ? 'On the top of the file (line 1 of the old version)' : 'On the top of the file (line 1)' },
      onclick: () => openTopDraft(f),
    }, icon('comment'), h('span', { class: 'fcomment-t' }, ' Comment')) : null,
    h('label', { class: 'viewed-toggle', 'data-action': 'viewed.toggle' }, cb, ' Viewed'));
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

// f.state (review.fileState) and the flags read off it: viewed,
// changedSinceViewed, partly.
function setState(f, st) {
  f.state = st;
  f.viewed = st.state === 'viewed';
  f.changedSinceViewed = st.state === 'changed';
  f.partly = st.state === 'partly';
}

// Writes f.viewed / f.collapsed to the file's section and checkbox.
function renderFileHead(f) {
  f.sec.classList.toggle('collapsed', !!f.collapsed);
  f.sec.classList.toggle('is-viewed', !!f.viewed);
  const st = f.state || {};
  f.viewedBox.checked = !!f.viewed;
  // Partly viewed: some of the changes to it here were viewed (in their
  // commits, or on another branch); a click marks all.
  f.viewedBox.indeterminate = !!f.partly;
  f.viewedBox.disabled = st.state === 'none';
  setTip(f.viewedBox.parentElement, st.state === 'none' ? "deck could not identify this change, so it can't be marked" : '');
  f.changedEl.hidden = !f.changedSinceViewed;
  f.partlyEl.hidden = !f.partly;
  if (f.partly) f.partlyBadge.title = `Viewed in ${st.k} of the ${st.n} changes to it here; the rest are new to you`;
  renderRevealed(f);
  f.toggleBtn.setAttribute('aria-expanded', String(!f.collapsed));
  f.toggleBtn.setAttribute('aria-label', `${f.collapsed ? 'Expand' : 'Collapse'} ${baseName(f.meta.path)}`);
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

// Mark (v) or unmark f, at once: the seen map changes now and the write
// follows (marks.js), so the callers (keys/cursor.js) read f.viewed right
// after. quiet: no scrolling (a folder does it once). Always the user's
// own mark (x, the checkbox).
export function setViewed(f, v, quiet) {
  markFiles([f], v, { quiet, own: true });
}

// What a toggle of files writes: each file's own key and every piece
// (review.keysOf; an unmark also the via keys), as one write. Then the
// files re-derive; a marked file folds, an unmarked one opens, and the
// view filter applies at once (a marked file leaves the inbox now).
// own: the user's own mark (x, the checkbox, X, a folder's Mark all
// viewed): it goes on the undo stack, and the 'Viewed …' toast says so.
function markFiles(files, v, { quiet = false, own = false } = {}) {
  const fs = files.filter((f) => f.state && f.state.state !== 'none');
  if (!fs.length) {
    if (files.length && !quiet) toast("deck could not identify this change, so it can't be marked", '', null, { key: 'viewed-none' });
    return;
  }
  const keys = dedupe(fs.flatMap((f) => keysOf(f.meta.review, f.meta.path, { unmark: !v })));
  const prev = writeKeys(keys, v);
  for (const f of fs) {
    syncFile(f, { local: true });
    if (f.folder) renderFolderHead(f.folder);
    // Your own mark takes back a reveal: the file leaves the inbox now.
    if (own) f.revealed = false;
  }
  renderCommits({ inPlace: true });
  if (own) recordUndo({ v, keys, was: wasOn(keys, prev), paths: fs.map((f) => f.meta.path) });
  if (!quiet && v) {
    // Keep the header in view when collapsing from below.
    const f = fs[0];
    const c = $('#center');
    if (f.sec.offsetTop < c.scrollTop) f.sec.scrollIntoView({ block: 'start' });
  }
  // The file you are reading is done: on to the next one to read.
  const here = own && v && fs.length === 1 && S.focus === fs[0].meta.path ? fs[0] : null;
  const i = S.files.indexOf(here);
  const next = here && [...S.files.slice(i + 1), ...S.files.slice(0, i)].find((f) => !f.viewed && f.state?.state !== 'none');
  if (next) S.focus = next.meta.path;
  if (!applyViewFilter()) renderTree();
  if (next) focusOn(next.meta.path, { push: false });
}

const wasOn = (keys, prev) => keys.map((k) => !!(prev.get(seenKey(k.path, k.pid)) || {}).on);

// --- undo: u, and the 'Viewed …' toast's Undo (undo.js) -----------------------------

const undo = createUndo();
let toastGroup = null; // the group the 'viewed' toast stands for

// A mark made while the toast for the last one is up joins its group:
// one toast, 'Viewed 3 files'.
function recordUndo(e) {
  const top = undo.top();
  undo.push(e, { merge: !!top && toastGroup === top.group && toastShown('viewed') });
  showUndoToast(e.group);
}

function showUndoToast(g) {
  toastGroup = g;
  toast(groupText(undo.group(g)), '', { label: 'Undo (u)', fn: () => undoGroup(g) }, { key: 'viewed', life: 5000 });
}

// u: the last viewed action, undone; again for the one before (a stack per
// page, cleared when the worktree changes).
export function undoViewed() {
  const e = undo.pop();
  if (!e) return toast('Nothing to undo', '', null, { key: 'viewed' });
  revert([e]);
}

// The toast's Undo: every action it counts.
function undoGroup(g) {
  revert(undo.popGroup(g));
}

// Writes back what the entries changed (newest first), re-derives, and
// puts the key cursor on the first file they named that shows again.
function revert(es) {
  if (!es.length) return;
  for (const e of es) {
    const back = revertKeys(e);
    if (back.length) writeKeys(back, !e.v);
  }
  syncReview();
  // A mark undone opens its files again, as an unmark does.
  for (const e of es) {
    if (!e.v) continue;
    for (const p of e.paths || []) {
      const f = S.byPath.get(p);
      if (f && !f.viewed && f.collapsed) setCollapsed(f, false);
    }
  }
  toastGroup = null;
  toast(undoneText([...es].reverse()), '', null, { key: 'viewed' });
  const f = es.flatMap((e) => e.paths || []).map((p) => S.byPath.get(p)).find((x) => x && !x.filtered);
  if (f) emit('viewed-undone', f);
}

export function clearUndo() {
  undo.clear();
  toastGroup = null;
}

// x on a graph row: mark every change of that commit (or of the
// uncommitted node) read, or, when it is read, unmark them.
export function markNode(id) {
  const units = graphUnits(id);
  if (units === undefined) return;
  if (units === null) return toast("deck can't split this merge into changes, so it can't be marked", '', null, { key: 'viewed-none' });
  if (!units.length) return toast('This commit has no changes of its own to mark', '', null, { key: 'viewed-none' });
  const mark = nodeState(units, S.seen).state !== 'read';
  const keys = keysOfUnits(units, id, { unmark: !mark });
  const prev = writeKeys(keys, mark, { mode: 'commits', from: id, to: id });
  recordUndo({ v: mark, keys, was: wasOn(keys, prev), label: nodeLabel(id) });
  syncReview();
}

// A file shown viewed because its own key was marked after its pieces
// (a change you reviewed, then committed in parts; a range whose net
// change you read) has unread pieces: mark them too, quietly, so the
// graph agrees with what the file shows. Idempotent.
// Pieces read but never marked as their commit's (review.adoptKeys) are
// re-marked the same way.
export function markImplied() {
  const keys = dedupe([
    ...S.files.flatMap((f) => (f.state && f.state.ownWins ? f.state.uncovered : [])
      .map((p) => ({ path: p.path, pid: p.pid, unit: p.unit || null }))),
    ...S.files.flatMap((f) => (f.meta.review ? adoptKeys([...(f.meta.review.pieces || []), ...(f.meta.review.covers || [])], S.seen) : [])),
  ]);
  if (!keys.length) return;
  writeKeys(keys, true, undefined, { implied: true });
  renderCommits({ inPlace: true });
}

// The graph's commit units read but never marked as that commit's
// (review.adoptKeys): re-marked, implied, after each graph load.
export function adoptUnits() {
  const log = S.log;
  if (!log || log.error || !Array.isArray(log.nodes)) return;
  const keys = dedupe(log.nodes.flatMap((n) => adoptKeys(n.units, S.seen, n.sha)));
  if (keys.length) writeKeys(keys, true, undefined, { implied: true });
}

// Marks an older deck kept in localStorage (state.legacyViewed), for the
// files of this diff: written once, quietly, then dropped there.
export function migrateLegacy() {
  const fs = S.files.filter((f) => f.meta.hash && legacyViewed(f.meta.path, f.meta.hash));
  if (!fs.length) return;
  for (const f of fs) dropLegacy(f.meta.path, f.meta.hash);
  const todo = fs.filter((f) => !f.viewed && f.state && f.state.state !== 'none');
  if (!todo.length) return;
  markFiles(todo, true, { quiet: true });
}

// Re-derive f from its review and the seen map; its head re-renders only
// on a change. A file that became viewed folds. local: a toggle here,
// where an unmark opens it too.
function syncFile(f, { local = false } = {}) {
  const was = f.state;
  const st = fileState(f.meta.review, f.meta.path, S.seen);
  setState(f, st);
  const same = was && was.state === st.state && was.k === st.k && was.n === st.n;
  if (local) f.collapsed = f.viewed || f.empty;
  else if (f.viewed && !(was && was.state === 'viewed')) f.collapsed = true;
  else if (same) return false;
  renderFileHead(f);
  return true;
}

// Every file re-derived (a viewed event, a reload of the review), then
// the folder heads, the filter, the tree and the graph.
export function syncReview() {
  let any = false;
  for (const f of S.files) if (syncFile(f)) any = true;
  if (S.folders) for (const d of S.folders.values()) renderFolderHead(d);
  // A file unmarked elsewhere, or changed since viewed, shows at once; one
  // viewed elsewhere leaves the inbox at once too.
  if (!applyViewFilter() && any) renderTree();
  renderCommits({ inPlace: true });
}
on('seen-reverted', () => syncReview());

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
    // The default engine turns grammars into JavaScript regular expressions,
    // and some lines then backtrack for half a minute with the page frozen
    // (Go: `f := func() map[K][]V {`). Oniguruma is what grammars target.
    preferredHighlighter: 'shiki-wasm',
    themeType: 'system',
    theme: { dark: 'github-dark-dimmed', light: 'github-light-high-contrast' },
    overflow: effectiveOverflow(),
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
      c.place = S.diff && !S.diff.structure ? 'panel' : 'unplaced';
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

// Expand the folder (and file) holding f, so something inside can be shown;
// a file the view filter hides shows for it (revealed, until the view or
// the filter changes, or you mark it). Every way to a thread or a file
// comes here.
export function revealFile(f) {
  if (!inFocus(f.meta.path)) focusOn(f.meta.path);
  emit('show-diff');
  if (wantsHidden(S.viewFilter, f, S.inboxClear)) {
    f.revealed = true;
    applyViewFilter();
  }
  if (f.folder && (f.folder.collapsed || f.folder.treeShut)) toggleFolder(f.folder, false);
  f.collapsed = !!f.empty;
  renderFileHead(f);
  emit('fold', f);
}

// --- the focus: everything, a folder or one file (S.focus) -------------------------

// Whether f is on screen: let through by the view filter, and in focus.
// The tree lists every file the filter lets through, in focus or not.
export const shows = (f) => !f.filtered && inFocus(f.meta.path);

// Another set of commits keeps the focus while it has those files. A path
// named by the URL, or an unchanged file of this view, stays as it is.
function settleFocus(view) {
  if (S.diff.structure) return false;
  const was = S.focusView;
  S.focusView = view;
  if (was === view) return false;
  const has = S.files.some((f) => inFocus(f.meta.path));
  if (!has && (S.focus.endsWith('/') || was)) {
    S.focus = '';
    writeUrl();
  }
  emit('focus');
  return true;
}

// The files in focus are open, whatever was folded or viewed before.
function openFocus() {
  if (!S.focus || !S.folders) return;
  for (const d of S.folders.values()) {
    const fs = d.files.filter((f) => inFocus(f.meta.path));
    if (!fs.length) continue;
    if (d.collapsed || d.treeShut) toggleFolder(d, false);
    if (S.focus.endsWith('/')) continue;
    fs[0].revealed = true;
    if (fs[0].collapsed && !fs[0].empty) setCollapsed(fs[0], false);
  }
  applyViewFilter({ anchor: false });
}

// S.focus on screen, from the top.
export function showFocus() {
  if (S.folders) {
    openFocus();
    for (const f of S.files) f.sec.hidden = !shows(f);
    syncFolders();
  }
  emit('focus');
  renderTree();
  const center = $('#center');
  center.scrollTop = 0;
  if (paneView(center).el !== center) $('#commitbar').nextElementSibling.scrollIntoView();
}

export function focusOn(path, { push = true } = {}) {
  S.focus = path;
  S.focusView = [S.wt, S.mode, S.from, S.to].join('\n');
  showFocus();
  writeUrl({ push });
}

export function scrollToFile(f) {
  if (S.focus !== f.meta.path) focusOn(f.meta.path);
  revealFile(f);
  renderFile(f);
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
  migrateLegacyFolds(S.wt);
  const els = [];
  for (const [dir, fs] of groups) {
    const d = { dir, files: fs, collapsed: isFolded(dir, 'diff'), treeShut: isFolded(dir, 'tree') };
    d.threadsEl = h('span', { class: 'fthreads' });
    d.viewedEl = h('span', { class: 'dviewed' });
    d.head = h('div', { class: 'dhead', onclick: (e) => { if (!e.composedPath().includes(d.viewedEl)) toggleFolder(d); } }, // (the clicked button may be gone by now)
      // The header's click (any spot but the viewed control) folds; the
      // button is its keyboard and screen-reader handle.
      d.toggleBtn = h('button', { class: 'ftoggle', type: 'button', 'data-action': 'folder.toggle' }, h('span', { class: 'chev' })),
      icon('folder'), h('span', { class: 'dpath', title: `${dir || '/'} · ${plural(fs.length, 'file')}` }, ...dirLabel(dir, S.commonDir)),
      d.threadsEl,
      h('span', { class: 'grow' }),
      d.viewedEl);
    d.el = h('div', { class: 'folder', dataset: { dir } }, d.head, ...fs.map((f) => f.sec));
    d.el.hidden = !fs.some(shows); // reused files keep their filter state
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
  // A single file at the root already has identical fold and Viewed controls.
  d.head.hidden = !d.dir && d.files.length === 1 && !d.collapsed;
  d.el.classList.toggle('collapsed', !!d.collapsed);
  d.toggleBtn.setAttribute('aria-expanded', String(!d.collapsed));
  d.toggleBtn.setAttribute('aria-label', `${d.collapsed ? 'Expand' : 'Collapse'} folder ${d.dir || '/'}`);
  const all = d.files.every((f) => f.viewed);
  if (d.allViewed === all) return;
  d.allViewed = all;
  put(d.viewedEl, all
    ? [h('span', { class: 'muted small' }, '✓ All viewed'),
      h('button', { class: 'btn sm ghost', 'data-action': 'viewed.folder', onclick: () => folderViewed(d) }, 'Undo')]
    : h('button', { class: 'btn sm ghost', 'data-action': 'viewed.folder', onclick: () => folderViewed(d) }, 'Mark all viewed'));
}

// Every fold of one folder (a tree row, a diff folder header, za / zc / zo
// on it, the diff's zM / zR) folds both its diff group and its tree row;
// only the tree's collapse / expand all (foldTree) folds the tree alone.
export function toggleFolder(d, collapsed) {
  const c = collapsed === undefined ? !d.collapsed : collapsed;
  d.collapsed = c;
  d.treeShut = c;
  renderFolderHead(d);
  setFolded([d.dir], ['diff', 'tree'], c);
  if (c && !d.el.hidden) {
    const center = $('#center');
    if (d.el.offsetTop < center.scrollTop) d.el.scrollIntoView({ block: 'start' });
  }
  renderTree();
}

// Many folders at once, diff and tree: one write, no layout reads. The tree
// and the scroll are the caller's.
export function foldFolders(ds, close) {
  for (const d of ds) {
    d.collapsed = d.treeShut = close;
    renderFolderHead(d);
  }
  setFolded(ds.map((d) => d.dir), ['diff', 'tree'], close);
}

// The files of a folder the view filter shows.
const shownFiles = (d) => d.files.filter((f) => !f.filtered);

// The tree's Collapse all / Expand all (zM / zR in the files window): every
// tree folder row that shows files shuts (or opens). The diff, its rows
// and its scroll don't change; nor does the filter (an opened folder shows
// only the files it lets through). Returns why nothing changed, or ''.
export function foldTree(close) {
  const why = treeFoldWhy(close);
  if (why) {
    toast(`${why}.`, '', null, { key: 'tree-fold' });
    return why;
  }
  const ds = [...S.folders.values()].filter((d) => !!d.treeShut !== close && shownFiles(d).length);
  for (const d of ds) d.treeShut = close;
  setFolded(ds.map((d) => d.dir), ['tree'], close);
  renderTree();
  return '';
}

// Why the tree's fold buttons (and zM / zR there) can't act now ('' when
// they can).
export function treeFoldWhy(close) {
  const ds = S.folders ? [...S.folders.values()].filter((d) => shownFiles(d).length) : [];
  return foldWhy(close, { query: treeQuery(), loaded: !!(S.diff && S.folders), shut: ds.map((d) => !!d.treeShut) });
}

// Mark every file viewed when any is not; otherwise unmark them all
// (one write either way, every piece too).
export function folderViewed(d) {
  const mark = d.files.some((f) => !f.viewed);
  markFiles(mark ? d.files.filter((f) => !f.viewed) : d.files, mark, { quiet: true, own: true });
  renderFolderHead(d);
  renderTree();
}

// Thread counts of a folder's files: all of them, or the ones given (the
// tree's folder row passes the files its filter shows).
export function folderCounts(d, files = d.files) {
  return threadCounts(files.flatMap((f) => [...(f.threads || []), ...(f.ghostList || [])]));
}

// A folder header counts the threads of the files it shows (as the tree's
// folder row does).
export function updateFolderCounts() {
  if (!S.folders) return;
  for (const d of S.folders.values()) {
    put(d.threadsEl, threadBadge(folderCounts(d, shownFiles(d))));
  }
}

// --- order: by path, always ---------------------------------------------------------

// S.files sorted by folder, then path (the folders in the order buildFolders
// meets them). Marks never move a file.
function orderFiles(files) {
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  S.files = [...files].sort((a, b) => cmp(dirOf(a.meta.path), dirOf(b.meta.path)) || cmp(a.meta.path, b.meta.path));
}

// --- the view filter: which files show (viewfilter.js) ----------------------------

// The key layer's part (keys/index.js sets it): fallback(hides) moves the
// diff and tree cursors off rows about to hide; anchor(stays) the element
// of the cursor's row when it is on screen and stays.
let hooks = { fallback: () => {}, anchor: () => null };
export function setFilterHooks(h2) {
  hooks = { ...hooks, ...h2 };
}

// buildFiles: a rebuilt file of the same view takes over its old object's
// reveal; prev null (another view) clears it.
function carryFilter(prev, f) {
  f.revealed = !!(prev && prev.revealed);
}

// Whether f is in the inbox: new, partly read or changed since viewed
// here, or with an open thread (shown or ghost).
function inboxOf(f) {
  const open = threadCounts([...(f.threads || []), ...(f.ghostList || [])]).open;
  return inInbox(f.state && f.state.state, open);
}

// A comment draft open on f (by path: its file may be rebuilt) keeps it shown.
const drafting = (f) => !!(S.draft && S.draft.f && S.draft.f.meta.path === f.meta.path);

// The one rule for hiding (Inbox): under Inbox a file out of
// the inbox hides at once, unless revealed or under a draft; when no file
// of the view is in the inbox (S.inboxClear) every file shows, folded as
// the view turns clear, under the 'Inbox clear' note. Cursors on rows
// about to hide move to the nearest row that stays, and the content on
// screen keeps its place (keepAnchor; anchor: false when the caller
// restores the scroll itself). Returns whether anything changed (the tree
// is then re-rendered).
export function applyViewFilter({ anchor = true } = {}) {
  if (!S.folders) {
    S.hiddenCount = 0;
    S.inboxClear = false;
    renderViewNote();
    return false;
  }
  for (const f of S.files) f.inbox = inboxOf(f);
  const clear = inboxClear(S.files);
  let changed = clear !== S.inboxClear;
  if (clear && !S.inboxClear) {
    for (const f of S.files) {
      if (f.collapsed) continue;
      f.collapsed = true;
      renderFileHead(f);
      emit('fold', f);
    }
  }
  S.inboxClear = clear;
  const hide = new Map(S.files.map((f) => [f, wantsHidden(S.viewFilter, f, clear) && !drafting(f) && S.focus !== f.meta.path]));
  const flips = S.files.filter((f) => hide.get(f) !== !!f.filtered);
  if (flips.length) {
    changed = true;
    const hides = (f) => hide.get(f);
    const run = () => {
      for (const f of flips) {
        f.filtered = hide.get(f);
        f.sec.hidden = !shows(f);
      }
      syncFolders();
    };
    if (anchor) {
      hooks.fallback(hides);
      keepAnchor((f) => !hides(f), run);
    } else {
      run(); // (buildFiles: the key layer places its cursor on 'files')
    }
  }
  for (const f of S.files) f.sec.hidden = !shows(f);
  // Every call, not only on flips: a rebuilt folder whose files all stay
  // hidden must stay hidden too.
  if (syncFolders()) changed = true;
  for (const f of S.files) if (renderRevealed(f)) changed = true;
  S.hiddenCount = S.files.filter((f) => f.filtered).length;
  renderViewNote();
  if (changed) {
    emit('filtered');
    renderTree();
  }
  return changed;
}

// A folder shows while any of its files does. Returns whether any changed.
function syncFolders() {
  let any = false;
  for (const d of S.folders.values()) {
    const hide = !d.files.some(shows);
    if (d.el.hidden !== hide) { d.el.hidden = hide; any = true; }
  }
  return any;
}

// A file shown although the filter would hide it says so: its header
// carries 'outside inbox' (the tree row is dashed: tree.js).
// Returns whether that changed.
function renderRevealed(f) {
  if (!f.revealedEl) return false;
  const on = !!f.revealed && !f.filtered && !f.inbox && S.viewFilter === 'inbox' && !S.inboxClear;
  if (f.revealedEl.hidden === !on) return false;
  f.revealedEl.hidden = !on;
  return true;
}

// Files hidden or shown above the view would move what is on screen: an
// element that stays (the cursor's row when on screen, else the first
// section that stays and reaches into the view) keeps its place on the
// screen. (CSS overflow-anchor would do it, but Safari lacks it.)
function keepAnchor(stays, fn) {
  const v = paneView($('#center'));
  let el = hooks.anchor(stays);
  if (!el) {
    for (const d of S.folders.values()) {
      if (!d.files.some(stays) || d.el.hidden) continue;
      const cands = d.collapsed ? [d.el] : d.files.filter((f) => stays(f) && shows(f)).map((f) => f.sec);
      el = cands.find((x) => {
        const r = x.getBoundingClientRect();
        return r.height > 0 && r.bottom > v.top;
      });
      if (el) break;
    }
  }
  const top = el ? el.getBoundingClientRect().top : 0;
  fn();
  if (!el || !el.isConnected) return;
  const d = el.getBoundingClientRect().top - top;
  if (Math.abs(d) >= 1) v.el.scrollBy({ top: d });
}

// The filter, set by the user (the Inbox / All buttons, zv, Show all):
// reveals go, and it is kept per browser.
export function setViewFilter(v) {
  v = validFilter(v);
  for (const f of S.files) f.revealed = false;
  S.viewFilter = v;
  store.set('fileFilter', v);
  applyViewFilter();
  emit('view-filter');
}

// The note over a view whose inbox is empty: 'Inbox clear · N files
// viewed', and the way on: the next commit with something to read, or
// 'All commits reviewed'. Re-rendered when the graph's states change.
export function renderViewNote() {
  const box = $('#inbox-note');
  if (!box) return;
  const on = !!S.diff && S.inboxClear;
  box.hidden = !on;
  if (!on) {
    box.dataset.text = '';
    return;
  }
  const next = nextUnreadId();
  const text = `${clearNote(S.files.length)}\n${next || ''}\n${S.log ? 1 : 0}`;
  if (box.dataset.text === text) return;
  box.dataset.text = text;
  put(box, h('span', { class: 'inbox-ok', 'aria-hidden': 'true' }, '✓'), h('b', null, clearNote(S.files.length)),
    next ? h('button', { class: 'btn sm primary', type: 'button', onclick: goNextUnread, 'data-action': 'commit.nextUnread', dataset: { tip: 'Older to newer, wrapping' } }, 'Next unread commit ▸')
      : S.log && !S.log.error ? h('span', { class: 'muted' }, 'All commits reviewed') : null);
}
on('graph', renderViewNote);
