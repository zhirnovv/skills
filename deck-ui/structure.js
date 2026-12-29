// The middle level: the files a commit or range changes. It shares the range
// with the code. Folds and search never modify the inbox or Viewed marks.
import { $, h, put, icon, editable, bindTextarea } from './dom.js';
import { S, on, emit, writeUrl, join, NARROW } from './state.js';
import { get, post } from './api.js';
import { graphNode, moveGraph } from './graph.js';
import { shortSha } from './fmt.js';
import { exitVisual } from './keys/cursor.js';
import { loadDiff, loadThreads } from './data.js';
import { showFocus, focusOn } from './files.js';
import { openThread } from './panel.js';
import { applyLayout, setMax } from './layout.js';
import { toast } from './toast.js';
import { K } from './keys/state.js';
import { keep, dropDraft, textOf } from './drafts.js';
import { hierarchy, rowsOf, notesOf, name, parent, moved } from './structure-model.js';

const list = () => $('#st-list');
const find = () => $('#st-search');
const folds = new Map();
const page = 500;
let snapshot, view, paths, pathsOf, notes = new Map(), tree, rows = [], selected, shown = page;
let scope = 'changes', compare = false, loading = false, error = '', generation = 0;
let codeScroll = 0, codeFocus = '', draft, searchTimer, lastIndex = 0;
let threadSignature = '';
const statuses = { added: 'New', deleted: 'Deleted', renamed: 'Moved', modified: 'Edited',
  unmerged: 'Conflict', 'type-changed': 'Type' };
const button = (label, action, cls = 'btn sm ghost', ...content) =>
  h('button', { class: cls, title: label, 'aria-label': label, onclick: action }, ...(content.length ? content : [label]));

// Commits, their files (structure) and the code are levels of one page.
// Changing depth never changes the selected Git range.
export async function setSurface(next, push = true, loadCode = true) {
  const body = document.body;
  const was = body.dataset.surface;
  S.surface = next;
  if (was === next) return;
  if (was === 'code') {
    codeScroll = $('#center').scrollTop;
    codeFocus = S.focus;
    if (next === 'structure' && S.focus) selected = S.focus;
  }
  if (was === 'structure') {
    clearTimeout(searchTimer);
  }
  if (next !== 'code' && K.visual) exitVisual();
  if (S.layout.max && S.layout.max !== 'diff') setMax(null);
  if (next !== 'code' && S.layout.win === 'tree') S.layout.win = 'diff';
  body.dataset.surface = next;
  body.classList.toggle('structure', S.structure);
  $('#history').hidden = !S.commits;
  $('#structure').hidden = !S.structure;
  $('#toggle-left').hidden = next !== 'code';
  $('#center').setAttribute('aria-label', { code: 'Diff', structure: 'Files', commits: 'Commits' }[next]);
  applyLayout();
  moveGraph();
  emit('surface');
  emit('status');
  if (push) writeUrl({ push: true });
  if (next === 'code') {
    if (push && loadCode && S.diff?.structure) await loadDiff();
    if (S.surface !== next) return;
    $('#center').scrollTop = codeFocus === S.focus ? codeScroll : 0;
  } else {
    $('#center').scrollTop = 0;
    if (S.structure) {
      const d = S.diff;
      // The graph updates before the debounced request. Don't flash a
      // different commit's paths under the new title during that interval.
      if (d && (d.mode !== S.mode || (S.mode === 'commits' && (d.from !== S.from || d.to !== S.to)))) reset();
      else refresh();
      list().focus({ preventScroll: true });
    }
  }
  if (push && matchMedia(NARROW).matches) $('#center').scrollIntoView();
}

function reset() {
  generation++;
  codeScroll = 0;
  clearTimeout(searchTimer);
  snapshot = view = paths = tree = selected = null;
  lastIndex = 0;
  S.structurePath = '';
  rows = [];
  loading = false;
  error = '';
  notes.clear();
  put(list());
  $('#st-count').textContent = 'Loading…';
}

function refresh() {
  if (!S.structure || !S.diff) return;
  const id = [S.wt, S.diff.base, S.diff.target].join('\n');
  const v = JSON.stringify([S.wt, S.base, S.mode, S.from, S.to]);
  if (snapshot && view === v) {
    if (snapshot !== id) follow(id);
    else render();
  } else {
    const at = selected;
    reset();
    selected = at; // the same file in another change, or after a reload
    snapshot = id;
    view = v;
    shown = page;
    $('#st-browser').scrollTop = 0;
    rebuild();
  }
  loadNotes(generation);
  if (scope !== 'changes') loadPaths();
}

// The same view over newer code (an edit, a stage, a commit): the place,
// the folds and the open file stay. The old paths show until the new come.
function follow(id) {
  generation++;
  snapshot = id;
  loading = false;
  error = '';
  rebuild();
}

async function loadPaths() {
  if ((paths && pathsOf === snapshot) || loading || !snapshot) return;
  const token = generation;
  loading = true;
  error = '';
  render();
  try {
    const result = await get('/api/structure', { wt: S.wt, rev: S.diff.target }, { latest: 'structure' });
    if (token === generation) {
      paths = result.paths;
      pathsOf = snapshot;
    }
  } catch (e) {
    if (!e.quiet && token === generation) error = e.message;
  } finally {
    if (token === generation) {
      loading = false;
      rebuild();
    }
  }
}

async function loadNotes(token) {
  try {
    const doc = await get('/api/artifacts', { wt: S.wt, name: 'structure.md', optional: 1 },
      { latest: 'structure-notes' });
    if (token !== generation || !snapshot) return;
    const applies = !doc.commit || S.diff.target.startsWith(doc.commit);
    const next = notesOf(applies ? doc.text || '' : '');
    if (next.size === notes.size && [...next].every(([k, v]) => notes.get(k) === v)) return;
    notes = next;
    for (const node of tree.entries.values()) node.note = notes.get(node.key) || '';
    render();
  } catch { /* An optional local artifact never blocks the Git view. */ }
}

function rebuild() {
  if (!S.diff) return;
  tree = hierarchy(S.diff.files, paths || [], scope, notes);
  render();
}

function chooseScope(value) {
  if (scope === value && !compare) return;
  scope = value;
  $('#st-browser').scrollTop = 0;
  compare = false;
  shown = page;
  rebuild();
  if (scope !== 'changes') loadPaths();
}

// Down to the code: a path, a folder ('src/') or everything ('').
// mode: of another view, such as the whole branch ('worktree').
export async function openCode(focus, mode = S.mode) {
  const wt = S.wt;
  const other = mode !== S.mode;
  if (other) {
    S.mode = mode;
    S.from = S.to = null;
  }
  S.focus = focus;
  S.focusView = [S.wt, S.mode, S.from, S.to].join('\n');
  await setSurface('code', true, !other);
  if (other) await loadDiff();
  if (S.surface !== 'code' || wt !== S.wt || S.focus !== focus) return;
  showFocus();
  const f = S.byPath.get(focus);
  if (f) emit('file-cursor', f);
}

function select(index, reveal = true) {
  if (!rows.length) return;
  index = Math.max(0, Math.min(index, rows.length - 1));
  selected = rows[index].node.key;
  lastIndex = index;
  S.structurePath = selected;
  emit('status');
  if (index >= shown) {
    shown = index + page;
    render();
  }
  list().querySelector('.active')?.classList.remove('active');
  const row = $('#st-' + index);
  if (!row) return;
  row.classList.add('active');
  list().setAttribute('aria-activedescendant', row.id);
  if (reveal) row.scrollIntoView({ block: 'nearest' });
}

// The keys' moves over the rows (keys/lists.js): fn(rows, i) is the row to go to.
export function structureMove(fn) {
  select(fn(rows, rows.findIndex(r => r.node.key === selected)));
}

export function structureFold() {
  const row = rows.find(r => r.node.key === selected);
  if (row?.node.dir) toggle(row.node, !row.open);
}

function toggle(n, open) {
  if (find().value) find().value = '';
  folds.set(n.key, open);
  render();
}

function drill(row) {
  if (!row) return;
  if (row.node.dir) return toggle(row.node, !row.open);
  openCode(row.node.key);
}

function rowLabel(n) {
  if (n.dir) return [icon('folder'), h('span', { class: 'st-name' }, name(n.key))];
  return [icon('file'), h('span', { class: 'st-name' }, name(n.key))];
}

function render() {
  if (!tree || !S.structure) return;
  clearTimeout(searchTimer);
  const q = find().value;
  const files = S.diff.files;
  const structural = files.filter(f => ['added', 'deleted', 'renamed', 'type-changed'].includes(f.status));
  for (const b of document.querySelectorAll('#st-scope [data-scope]'))
    b.setAttribute('aria-pressed', String(!compare && b.dataset.scope === scope));
  $('#st-compare').setAttribute('aria-pressed', String(compare));
  const wider = $('#st-scope-reset');
  wider.hidden = !compare && scope === 'changes';
  wider.textContent = compare ? 'Moves only ×' : scope === 'all' ? 'Every file ×' : 'Nearby files ×';
  wider.title = 'Back to the changed files';
  const match = q.trim().toLowerCase();
  rows = compare ? structural.filter(f => [f.path, f.oldPath].some(p => p?.toLowerCase().includes(match)))
    .map(f => ({ node: tree.entries.get(f.path), depth: 0 })) : rowsOf(tree.root, folds, q);
  const count = rows.filter(r => !r.node.dir).length;
  const total = files.length;
  const label = compare ? 'structural changes' : q ? 'matching files' : 'changed files';
  const sum = compare || q ? count : total;
  const nNew = files.filter(f => f.status === 'added').length;
  const nMoved = files.filter(moved).length;
  const nGone = files.filter(f => f.status === 'deleted').length;
  put($('#st-count'), loading && !paths && scope !== 'changes' && !compare ? 'Loading paths…' :
    [sum + ' ' + (sum === 1 ? label.slice(0, -1) : label),
      !compare && !q && nNew && nNew + ' new', !compare && !q && nMoved && nMoved + ' moved',
      !compare && !q && nGone && nGone + ' deleted'].filter(Boolean).join('  ·  '));
  const fold = $('#st-fold');
  fold.hidden = compare || !!q.trim() || !tree.root.children.some(n => n.dir);
  const collapse = rows.some(r => r.node.dir && r.open);
  fold.textContent = collapse ? 'Collapse' : 'Expand';
  fold.onclick = () => {
    for (const n of tree.entries.values()) if (n.dir) folds.set(n.key, !collapse);
    render();
  };
  const discussions = new Map();
  for (const th of S.threads) {
    if (th.broken || th.scope === 'commit' || th.status !== 'open') continue;
    const key = (th.anchor?.path || th.path) + (th.scope === 'folder' ? '/' : '');
    if (!discussions.has(key)) discussions.set(key, []);
    discussions.get(key).push(th);
  }
  let idx = rows.findIndex(r => r.node.key === selected);
  // The selected path is gone: stay where it was.
  if (idx < 0) idx = selected ? Math.max(0, Math.min(lastIndex, rows.length - 1)) : 0;
  lastIndex = idx;
  if (idx >= shown) shown = idx + page;
  selected = rows[idx]?.node.key;
  S.structurePath = selected;
  emit('status');
  const items = rows.slice(0, shown).map((row, i) => {
    const { node: n, depth, open } = row;
    const f = n.meta;
    const status = f?.status || (n.count ? 'group' : 'unchanged');
    const notesHere = discussions.get(n.key);
    const hint = n.note || (f && moved(f) && !compare ? 'From ' + f.oldPath : '');
    const main = compare ? [
      h('span', { class: 'st-before' }, f.status === 'added' ? '—' : f.oldPath || f.path),
      h('span', { class: 'st-arrow' }, '→'),
      h('span', { class: 'st-after' }, f.status === 'deleted' ? '—' : f.path)
    ] : [
      h('span', { class: 'st-indent', style: '--depth:' + Math.min(12, depth) }),
      h('span', { class: 'st-twist' + (open ? ' down' : '') }, n.dir && icon('right')),
      ...rowLabel(n),
      f && moved(f) && n.note ? h('span', { class: 'st-from' }, '← ' + f.oldPath) : null,
    ];
    const pick = () => { select(i, false); list().focus({ preventScroll: true }); };
    const title = n.key + (f && moved(f) ? ' ← ' + f.oldPath : '');
    return h('div', { class: 'st-row ' + status + (i === idx ? ' active' : '') + (compare ? ' pair' : ''),
      id: 'st-' + i, role: 'treeitem', 'aria-level': depth + 1, 'aria-expanded': n.dir ? String(open) : null,
      dataset: { path: n.key }, style: '--depth:' + Math.min(12, depth) },
      h('button', { class: 'st-path', tabindex: '-1', title, onclick: () => { pick(); drill(row); } },
        h('span', { class: 'st-line' }, main,
          h('span', { class: 'st-state' }, n.dir ? String(n.count || '') : statuses[status] || '')),
        hint && !compare ? h('span', { class: 'st-hint' }, hint) : null),
      notesHere && button('Open discussion on ' + n.key, () => {
        pick(); openThread(notesHere[0].id, { code: false });
      }, 'st-threads', icon('chat'), String(notesHere.length)),
      button('Comment on ' + n.key, () => { pick(); comment(n); }, 'st-add', icon('comment')));
  });
  if (compare) items.unshift(h('div', { class: 'st-head' }, h('span', null, 'Before'), h('span', null, 'After')));
  if (rows.length > shown) items.push(button('Show more (' + (rows.length - shown) + ')', () => { shown += page; render(); }));
  if (!rows.length && !loading) items.push(h('div', { class: 'st-empty' }, q ? 'No matching paths.' :
    compare ? 'No files were added, moved or removed.' : 'No changes here. Choose Everything to browse the snapshot.'));
  if (error && !compare && scope !== 'changes') items.unshift(h('div', { class: 'st-empty' }, error, button('Retry', loadPaths)));
  put(list(), ...items);
  if (idx < items.length && rows.length && idx < shown) list().setAttribute('aria-activedescendant', 'st-' + idx);
  else list().removeAttribute('aria-activedescendant');
}

function comment(n) {
  compose(n.key, { base: S.diff.base, from: S.diff.from, scope: n.dir ? 'folder' : 'file',
    path: n.key.replace(/\/$/, ''), side: n.newSide ? 'new' : 'old' });
}

function compose(title, anchor) {
  const dialog = $('#st-dialog');
  draft = { wt: S.wt, anchor, body: { rev: S.diff?.target, ...anchor } };
  $('#st-title').textContent = 'Comment on ' + title;
  $('#st-error').textContent = '';
  draft.key = anchor.scope === 'commit' ? `commit:${anchor.start || ''}:${anchor.commit}`
    : `path:${anchor.side}:${anchor.path}${anchor.scope === 'folder' ? '/' : ''}`;
  draft.label = 'Comment on ' + title;
  const input = $('#st-form textarea');
  input.value = textOf(draft.wt, draft.key);
  $('#st-cancel').textContent = input.value ? 'Discard' : 'Cancel';
  dialog.showModal();
}

function initComment() {
  const dialog = $('#st-dialog'), form = $('#st-form'), input = form.querySelector('textarea');
  on('show-discussion', (id, jump = false) => openThread(id, { code: jump }));
  on('discuss-commit', ({ commit, start }) => {
    const title = start ? shortSha(start) + '…' + shortSha(commit)
      : shortSha(commit) + ' · ' + graphNode(commit).subject;
    compose(title, { scope: 'commit', commit, start });
  });
  // Escape puts it aside (drafts.js); only Discard throws the text away.
  const saving = () => form.querySelector('.primary').disabled;
  const close = () => {
    if (saving()) return;
    if (input.value.trim()) toast('Comment kept under Not sent.', '', null, { key: 'draft-kept' });
    dialog.close();
  };
  keep(input, () => ({ wt: draft.wt, repo: S.repo, key: draft.key, label: draft.label, anchor: draft.anchor }));
  input.addEventListener('input', () => { $('#st-cancel').textContent = input.value.trim() ? 'Discard' : 'Cancel'; });
  bindTextarea(input, { submit: () => form.requestSubmit(), escape: close });
  $('#st-cancel').onclick = () => {
    if (saving()) return;
    dropDraft(draft.wt, draft.key);
    dialog.close();
  };
  dialog.oncancel = e => { e.preventDefault(); close(); };
  dialog.onclose = () => { input.value = ''; emit('drafts'); };
  on('resume-comment', ({ label, anchor }) => compose(label.replace(/^Comment on /, ''),
    anchor.scope === 'commit' ? anchor : { ...anchor, base: S.diff?.base, from: S.diff?.from }));
  form.onsubmit = async e => {
    e.preventDefault();
    const send = form.querySelector('.primary');
    if (send.disabled || !input.value.trim()) return;
    send.disabled = true;
    const { wt, key, body } = draft;
    try {
      const th = await post('/api/threads', { wt, ...body, body: input.value.trim() }, { target: body.rev });
      dropDraft(wt, key);
      dialog.close();
      if (S.wt !== wt) return;
      await loadThreads();
      openThread(th.id, { code: false });
    } catch (err) {
      $('#st-error').textContent = err.message;
    } finally { send.disabled = false; }
  };
}

function keydown(e) {
  if (!S.structure || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
      document.querySelector('dialog[open], :popover-open') || K.help || K.pending.length || K.count) return;
  if (e.target === find() && ['Escape', 'Enter'].includes(e.key)) {
    if (e.key === 'Escape') find().value = '';
    render();
    list().focus();
    e.preventDefault();
    return;
  }
  if ($('#structure').inert || S.layout.win !== 'diff' || editable(e.target) || e.target.closest('select, #right, #left') ||
      (e.target.closest('button') && [' ', 'Enter'].includes(e.key))) return;
  const i = rows.findIndex(r => r.node.key === selected);
  const row = rows[i];
  const n = row?.node;
  switch (e.key) {
    case 'h': case 'ArrowLeft':
      if (n?.dir && row.open) toggle(n, false);
      else if (!compare && n && parent(n.key)) select(rows.findIndex(r => r.node.key === parent(n.key)));
      else emit('back');
      break;
    case 'l': case 'ArrowRight':
      if (n?.dir && row.open) select(i + 1);
      else drill(row);
      break;
    case 'Enter': case ' ': drill(row); break;
    case 'a': openCode(''); break;
    case 'c': if (n) comment(n); break;
    case '/': find().focus(); break;
    case 'Escape':
      if (find().value) { find().value = ''; render(); }
      else emit('up');
      break;
    case 'Home': select(0); break;
    case 'End': select(rows.length - 1); break;
    default: return;
  }
  e.preventDefault();
}

export function initStructure() {
  initComment();
  on('level', next => setSurface(next));
  $('#st-all').onclick = () => openCode('');
  $('#tree-all').onclick = () => focusOn('');
  $('#st-scope-reset').onclick = () => chooseScope('changes');
  on('drill-commit', () => setSurface('structure', false));
  on('structure-code', async go => {
    await setSurface('code');
    if (S.surface === 'code' && !S.diff?.structure) join(go);
  });
  on('structure-toggle', () => {
    if (!S.structure) return setSurface('structure');
    openCode(rows.find(r => r.node.key === selected)?.node.key || '');
  });
  for (const b of document.querySelectorAll('#st-scope [data-scope]')) b.onclick = () => chooseScope(b.dataset.scope);
  $('#st-compare').onclick = () => {
    compare = !compare;
    $('#st-browser').scrollTop = 0;
    shown = page;
    render();
  };
  find().oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      shown = page;
      selected = null;
      $('#st-browser').scrollTop = 0;
      render();
    }, 90);
  };
  window.addEventListener('focus', () => { if (S.structure && snapshot) loadNotes(generation); });
  document.addEventListener('keydown', keydown);
  on('reset', () => {
    reset();
    folds.clear();
    compare = false;
    scope = 'changes';
    find().value = '';
  });
  on('files', refresh);
  on('structure-refresh', refresh);
  on('structure-notes', () => { if (snapshot) loadNotes(generation); });
  on('threads', () => {
    if (!S.structure) return;
    const signature = JSON.stringify(S.threads.filter(t => t.status === 'open' && t.scope !== 'commit')
      .map(t => [t.id, t.scope, t.anchor?.path || t.path]));
    if (signature !== threadSignature) render();
    threadSignature = signature;
  });
  on('structure-path', th => {
    if (th.scope === 'commit') {
      if (th.pin?.pin !== 'pinned') return toast('This commit left the branch.');
      const first = th.start || th.commit;
      if (S.mode === 'commits' && S.from === first && S.to === th.commit) {
        if (S.commits) setSurface('structure');
        return;
      }
      S.mode = 'commits';
      S.from = first;
      S.to = th.commit;
      if (S.commits) setSurface('structure', false);
      return loadDiff({ push: true });
    }
    setSurface('structure');
    const key = th.path + (th.scope === 'folder' ? '/' : '');
    if (!tree) return;
    compare = false;
    find().value = '';
    for (let d = parent(key); d; d = parent(d)) folds.set(d, true);
    const reveal = () => {
      render();
      const i = rows.findIndex(r => r.node.key === key);
      if (i >= 0) select(i);
      else toast('Path outside this snapshot');
    };
    if (tree.entries.has(key)) return reveal();
    scope = 'all';
    if (paths) { rebuild(); reveal(); }
    else loadPaths().then(reveal);
  });
  setSurface(S.surface, false);
}
