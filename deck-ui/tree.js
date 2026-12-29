// The file tree in the left panel: the files the text filter and the view
// filter (viewfilter.js: Inbox / All) both let through, in path order,
// under folder rows that fold (d.treeShut), and the Files header (counts,
// the hidden or inbox-clear note, the fold buttons).

import { $, h, icon, put, ltr, plural, setTip } from './dom.js';
import { baseName, dirOf, dirText, relDir, renamedFrom } from './fmt.js';
import { S, emit } from './state.js';
import { threadCounts } from './model.js';
import { statusLetterEl, threadBadge } from './chips.js';
import { updateFolderCounts, folderCounts, toggleFolder, scrollToFile, focusOn, setViewFilter, treeFoldWhy } from './files.js';
import { hiddenNote, clearNote, totalText } from './viewfilter.js';

// Tree rows never take focus from a click (Enter then follows the keyboard
// cursor, not a stale focused row); a focused text box still blurs.
function noFocus(e) {
  e.preventDefault();
  const a = document.activeElement;
  if (a && a !== document.body && a.blur) a.blur();
}

// The filter ignores case and accents: 'debit' finds 'débit'. fold(s)
// gives the folded text and, for each of its characters, the index in s it
// came from, so a match maps back onto the text as shown.
function fold(s) {
  let out = '';
  const at = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < f.length; k++) at.push(i);
    out += f;
    i += ch.length;
  }
  at.push(s.length);
  return { text: out, at };
}
const foldQuery = (q) => fold(q.trim()).text;

// The file filter as typed (trimmed; '' when none).
export const treeQuery = () => ($('#tree-filter').value || '').trim();

// A folder row's fold (click; Enter, h, l in the files window): toggles
// what the row shows (d.treeShut), or sets it; the diff group folds with
// it. While the filter is set every folder shows open, so it folds
// nothing (the diff would fold while the row still read open): false then.
export function foldFromTree(d, collapsed) {
  if (!d || treeQuery()) return false;
  const c = collapsed === undefined ? !d.treeShut : collapsed;
  if (collapsed === undefined || !!d.treeShut !== c || !!d.collapsed !== c) toggleFolder(d, c);
  return true;
}

const showAll = (label, aria) => h('button', { class: 'btn sm ghost', type: 'button', 'aria-label': aria, onclick: () => setViewFilter('all') }, label);

// Where q (folded) first matches in path: [start, end) in path, or null.
function matchIn(path, q) {
  if (!q) return null;
  const f = fold(path);
  const i = f.text.indexOf(q);
  return i < 0 ? null : [f.at[i], f.at[i + q.length]];
}

// The part of a path shown as text (from index off): its overlap with the
// match m wrapped in <mark>, as nodes (no innerHTML). wrap turns each plain
// piece into a node (ltr marks). A match across folder and name marks its
// part in each.
function marked(text, off, m, wrap = (s) => s) {
  const a = m ? Math.max(m[0] - off, 0) : 0, b = m ? Math.min(m[1] - off, text.length) : 0;
  if (b <= a) return [wrap(text)];
  return [wrap(text.slice(0, a)), h('mark', null, wrap(text.slice(a, b))), wrap(text.slice(b))].filter(Boolean);
}

// A rename the filter found by its old path: 'from internal/util/' (its
// old folder, when only the folder changed; else the whole old path), the
// match marked, so the row says why it matched.
function fromHint(meta, m) {
  const old = meta.oldPath;
  const text = baseName(old) === baseName(meta.path) ? dirText(dirOf(old)) : old;
  // Cut at its start, as folder labels are: the end, nearest the name, shows.
  return h('span', { class: 'tfrom' }, 'from ', h('span', { class: 'tfrom-p' }, ...marked(text, 0, m, ltr)));
}

export function renderTree() {
  if (!S.diff) {
    // Loading, failed or gone: no counts, which would claim '0 files'.
    put($('#tree-total'));
    put($('#tree'));
    renderNote('');
    renderFoldButtons();
    emit('tree');
    return;
  }
  updateFolderCounts();
  const raw = treeQuery();
  const q = foldQuery(raw);
  // The filter matches the full path ({at}), or a rename's old path
  // ({old}: the row then says where it came from, with the match marked);
  // folded folders open while it is set (their saved fold state is
  // untouched).
  const match = new Map();
  if (q) {
    for (const f of S.files) {
      const at = matchIn(f.meta.path, q);
      const old = !at && renamedFrom(f.meta) ? matchIn(f.meta.oldPath, q) : null;
      if (at || old) match.set(f, { at, old });
    }
  }
  // Shown: matched by the text filter and let through by the view filter.
  const matched = q ? S.files.filter((f) => match.has(f)) : S.files;
  const shown = matched.filter((f) => !f.filtered);
  const head = $('#tree-all');
  if (S.focus) head.removeAttribute('aria-current');
  else head.setAttribute('aria-current', 'true');
  const count = totalText(shown.length, S.files.length);
  put($('#tree-total'), h('b', null, 'All files'), h('span', { class: 'tree-number' },
    shown.length === S.files.length ? String(shown.length) : `${shown.length} / ${S.files.length}`));
  $('#tree-total').title = count;
  const flat = S.folders.size === 1 && S.folders.has('');
  $('#tree').classList.toggle('flat', flat);
  $('#tree-fold').hidden = $('#tree-unfold').hidden = flat;
  $('#left-scroll').classList.toggle('short-list', S.files.length <= 6);
  renderNote(S.inboxClear ? clearNote(S.files.length) : hiddenNote(S.hiddenCount));
  // A folder row counts the threads of the files it shows: all of them,
  // or under the filter only the matching ones.
  const shownIn = new Map(); // folder -> its files shown
  for (const f of shown) shownIn.set(f.folder, [...(shownIn.get(f.folder) || []), f]);
  let lastDir = null;
  const rows = [];
  if (S.commonDir) rows.push(h('div', { class: 'tprefix', title: 'All changed files are under ' + S.commonDir }, ltr('in ' + S.commonDir)));
  for (const f of shown) {
    const p = f.meta.path;
    const d = f.folder;
    const dir = d.dir;
    const folded = !!(d && d.treeShut) && !q;
    const m = match.has(f) ? match.get(f).at : null;
    if (dir !== lastDir && (dir || folded || S.folders.size > 1)) {
      const label = relDir(dir, S.commonDir);
      // The folder row marks the part of its first file's match in the
      // folder (the label starts after the shared prefix).
      const off = dir && S.commonDir && (dir + '/').startsWith(S.commonDir) ? S.commonDir.length : 0;
      const inLabel = dir && label !== './';
      const key = dir ? dir + '/' : './';
      const tip = q ? ' (folders stay open while filtering)' : ' (the arrow folds it)';
      rows.push(h('button', { class: 'tdir' + (folded ? ' folded' : ''), dataset: { k: 'd:' + dir }, tabindex: '-1', 'aria-expanded': String(!folded), onmousedown: noFocus, title: (dir || '/') + tip, 'aria-current': S.focus === key ? 'true' : null,
        onclick: (e) => (e.target.closest('.tcaret') ? foldFromTree(d) : focusOn(key)) },
        h('span', { class: 'tcaret' }, h('span', { class: 'chev' })),
        icon('folder'), h('span', { class: 'tdname' }, ...(inLabel ? marked(label, off, m, ltr) : [ltr(label)])),
        // Shown when folded, summed over files that pass the filters.
        threadBadge(folderCounts(d, shownIn.get(d)))));
      lastDir = dir;
    }
    if (folded) continue;
    const counts = threadCounts([...(f.threads || []), ...(f.ghostList || [])]);
    const st = f.state || {};
    const stats = f.meta.binary ? 'Binary file' : [
      f.meta.additions && '+' + f.meta.additions,
      f.meta.deletions && '−' + f.meta.deletions,
    ].filter(Boolean).join(' ');
    rows.push(h('button', {
      class: 'tfile' + (f.viewed ? ' is-viewed' : '') + (f.changedSinceViewed ? ' is-changed' : '') + (f.partly ? ' is-partly' : '') + (f.revealed && !f.inbox && !S.inboxClear && S.viewFilter === 'inbox' ? ' is-revealed' : ''),
      title: (renamedFrom(f.meta) ? `${f.meta.oldPath} → ${p}` : p) + (stats ? '\n' + stats : '') + (f.revealed && !f.inbox && !S.inboxClear ? '\nShown for its thread; outside the inbox' : ''),
      dataset: { k: 'f:' + p },
      'aria-current': S.focus === p ? 'true' : null,
      tabindex: '-1',
      onmousedown: noFocus,
      onclick: () => { scrollToFile(f); emit('file-cursor', f); },
    },
    icon('file'),
    h('span', { class: 'tname' }, ...marked(baseName(p), p.length - baseName(p).length, m)),
    match.has(f) && match.get(f).old ? fromHint(f.meta, match.get(f).old) : null,
    // Not viewed as it is now: changed since viewed (•), or partly (◐).
    f.changedSinceViewed ? h('span', { class: 'tmark', title: 'Changed since viewed' }, '•')
      : f.partly ? h('span', { class: 'tmark partly', title: `Partly viewed (${st.k} of ${st.n} changes)` }, '◐') : null,
    threadBadge(counts),
    statusLetterEl(f.meta, f.fd)));
  }
  // (Under Inbox some file always shows: an empty inbox shows them all.)
  if (!shown.length && S.files.length && q) {
    const byView = matched.length - shown.length;
    rows.push(h('div', { class: 'tempty muted' }, `No files match “${raw}”`,
      byView ? [` (${byView} viewed, hidden by Inbox · `, showAll('Show all', `Show the ${plural(byView, 'hidden file')}`), ')'] : null));
  }
  put($('#tree'), ...rows);
  renderFoldButtons();
  emit('tree');
}

// Announce how many files Inbox hides. Show the note when Inbox clears.
function renderNote(text) {
  const el = $('#tree-note');
  if (!el || el.dataset.text === text) return;
  el.dataset.text = text;
  el.hidden = !text;
  el.classList.toggle('sr-only', !S.inboxClear);
  el.textContent = text;
}

// The Collapse all / Expand all buttons: aria-disabled (still focusable,
// tooltip kept, the reason its second line) with the reason kept for a
// click to toast (app.js).
function renderFoldButtons() {
  for (const [id, close] of [['#tree-fold', true], ['#tree-unfold', false]]) {
    const b = $(id);
    if (!b) continue;
    const why = treeFoldWhy(close);
    b.setAttribute('aria-disabled', String(!!why));
    b.dataset.why = why;
    setTip(b, why);
  }
}
