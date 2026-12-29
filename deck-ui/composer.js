// The composer: a new comment, at the top of the thread panel. The lines it
// is about stay tinted in the diff.

import { $, h, put, bindTextarea, keepFocus, setTip } from './dom.js';
import { baseName, locText, COMPOSE_HINT } from './fmt.js';
import { post } from './api.js';
import { S, emit, on } from './state.js';
import { toast, toastError } from './toast.js';
import { loadThreads } from './data.js';
import { renderFile } from './files.js';
import { paintRanges, lineText, findLines } from './ranges.js';
import { keep, saveDraft, dropDraft, draftOf, textOf } from './drafts.js';
import { openThread, revealInPanel } from './panel.js';
import { setPane, setMax } from './layout.js';

let draftNode = null;
let draftSeq = 0;

// The composer this tab has open, by worktree: a reload, or coming back
// to its file, opens it again.
const openKey = () => 'deck:composer:' + S.wt;
function remember(id) {
  try {
    if (id) sessionStorage.setItem(openKey(), id);
    else sessionStorage.removeItem(openKey());
  } catch {
    /* storage blocked: the shelf still has it */
  }
}

// S.draft as drafts.js keeps it. code: the lines it is about, to find
// them again in another diff.
function about(d = S.draft) {
  if (!d) return null;
  const { path } = d.f.meta;
  return { wt: S.wt, repo: S.repo, key: d.id, path, side: d.side, start: d.start, end: d.end, top: d.top, code: d.code,
    label: d.top ? `Comment on ${baseName(path)}` : `Comment on ${locText({ path, lines: [d.start, d.end] })}` };
}

const MAX_CODE = 200; // lines; a longer range isn't looked for
function codeOf(f, side, start, end) {
  if (end - start >= MAX_CODE) return null;
  const out = [];
  for (let n = start; n <= end; n++) out.push(lineText(f, side, n));
  return out.includes(null) ? null : out;
}

// Open a kept draft on its lines in this view; false when they aren't in it.
function reopen(v, quiet) {
  const f = S.byPath.get(v.path);
  if (!f || !f.fd) return false;
  const at = v.top ? [v.start, v.end] : v.code && findLines(v.code, f, v.side, v.start);
  if (!at) return false;
  openDraft(f, v.side, at[0], at[1], v.top, { id: v.key, text: v.text, quiet });
  return true;
}

// Continue, from the shelf.
export function resumeDraft(v) {
  if (S.draft && draftText().trim()) return toast('Send or discard the open comment first.', '', null, { key: 'draft-open' });
  const go = () => reopen(v) || toast(`${baseName(v.path)} doesn't show those lines in this view. Select lines to comment on, then paste.`, '', null, { key: 'draft-lines' });
  if (S.diff && S.diff.structure) emit('structure-code', go);
  else go();
}

on('files', () => {
  if (S.draft || !S.files.length) return;
  let id = null;
  try {
    id = sessionStorage.getItem(openKey());
  } catch {
    return;
  }
  const v = id && draftOf(S.wt, id);
  if (v) reopen(v, true);
});

function draftBox() {
  return draftNode && draftNode.querySelector('textarea');
}

// Where '+ comment' (and c on a file) comments: line 1 of the file, on the
// old side for a deleted file. The server has no whole-file anchor, so this
// is a line-1 comment, labelled as the top of the file. null when there is no
// line 1 to comment on (binary, or an empty file on that side).
export function wholeFileAnchor(f) {
  const m = f.meta;
  if (m.binary) return null;
  const deleted = m.status === 'deleted';
  if (deleted ? m.deletions === 0 : m.status === 'added' && m.additions === 0) return null;
  return { side: deleted ? 'deletions' : 'additions', start: 1, end: 1, top: true };
}

// The draft for a top-of-file comment on f; a toast when f has no line 1.
export function openTopDraft(f) {
  const a = wholeFileAnchor(f);
  if (!a) return toast(f.meta.binary ? 'Binary files take no comments.' : 'This file is empty: nothing to comment on.');
  openDraft(f, a.side, a.start, a.end, true);
}

// top: a comment on the top of the file (wholeFileAnchor).
// quiet: it comes back by itself, so it takes no focus.
export function openDraft(f, side, start, end, top, { id, text, quiet } = {}) {
  renderFile(f);
  const keepText = text ?? draftText();
  const prev = S.draft && S.draft.f;
  S.draft = { f, side, start, end, top: !!top, key: ++draftSeq, code: codeOf(f, side, start, end),
    id: id || (S.draft && S.draft.id) || `line:${Date.now().toString(36)}${draftSeq}` };
  remember(S.draft.id);
  if (keepText) saveDraft({ ...about(), text: keepText });
  emit('draft'); // an unpinned thread's card offers these lines (Repin to selection)
  draftNode = buildDraft(keepText);
  if (S.layout.hidden.right) setPane('right', true);
  if (!quiet && S.layout.max && S.layout.max !== 'threads') setMax(null);
  put($('#draft-slot'), draftNode);
  if (prev && prev !== f) paintRanges(prev);
  paintRanges(f);
  if (!quiet) requestAnimationFrame(() => {
    const ta = draftBox();
    if (ta) {
      ta.focus({ preventScroll: true });
      // Title and box below the sticky threads header.
      revealInPanel(draftNode);
    }
  });
}

// Discards the text, or with keepText leaves it on the shelf (unsent.js).
export function closeDraft({ keepText } = {}) {
  const f = S.draft && S.draft.f;
  if (S.draft && !keepText) {
    dropDraft(S.wt, S.draft.id);
    remember(null);
  }
  S.draft = null;
  draftNode = null;
  put($('#draft-slot'));
  emit('draft');
  if (f && f.inst && S.files.includes(f)) {
    if (f.fd) paintRanges(f);
    try {
      f.inst.setSelectedLines(null);
    } catch {
      /* ignore */
    }
  }
  emit('repaint');
}

// The draft's file was rebuilt from a new diff (files.remapDraft): to
// lines [start, end] of nf, where its code is now, or, with null, nowhere
// in the new diff: the draft stays, text and all, but cannot post until
// lines are picked again (openDraft keeps the text) or its lines come
// back. d.linesFrom keeps the file the lines were picked in while the
// draft is stale, so a later diff (git stash pop) can find them again
// (draftLinesFrom); a range found clears the staleness.
export function retargetDraft(nf, range) {
  const d = S.draft;
  if (!d) return;
  if (range) {
    [d.start, d.end] = range;
    d.stale = false;
    d.linesFrom = null;
  } else if (!d.stale) {
    d.stale = true;
    d.linesFrom = d.f;
  }
  d.f = nf;
  if (range) d.code = codeOf(nf, d.side, d.start, d.end) || d.code;
  if (draftText()) saveDraft({ ...about(), text: draftText() });
  keepFocus(() => {
    draftNode = buildDraft(draftText());
    put($('#draft-slot'), draftNode);
  });
  emit('draft');
  paintRanges(nf);
}

// The file whose lines [d.start, d.end] are the draft's code: its own
// file, or while stale the one they were picked in.
export function draftLinesFrom(d) {
  return d.stale ? d.linesFrom : d.f;
}

// The draft's current text ('' when there is none).
export function draftText() {
  const ta = draftBox();
  return ta ? ta.value : '';
}

// Focus the draft's text box; false when there is no draft.
export function focusDraft() {
  const ta = draftBox();
  if (!ta) return false;
  ta.focus({ preventScroll: true });
  return true;
}

function buildDraft(text) {
  const d = S.draft;
  const ta = h('textarea', {
    class: 'c-reply',
    dataset: { focusKey: 'draft' },
    rows: '3',
    placeholder: `Leave a comment · ${COMPOSE_HINT}`,
  });
  bindTextarea(ta, {
    submit: () => submitDraft(ta),
    // An empty draft just goes away; one with text stays (Esc twice in
    // normal mode discards it).
    escape: () => (ta.value.trim() ? ta.blur() : closeDraft()),
  });
  ta.value = text || '';
  const cancel = h('button', { class: 'btn sm', onclick: () => closeDraft() });
  const label = () => { cancel.textContent = ta.value.trim() ? 'Discard' : 'Cancel'; };
  keep(ta, about);
  ta.addEventListener('input', label);
  label();
  const side = d.side === 'deletions' ? 'old' : 'new';
  const node = h('div', { class: 'card draft' + (d.stale ? ' stale' : '') },
    h('div', { class: 'c-head' },
      h('span', { class: 'draft-title' }, 'New comment'),
      h('span', { class: 'loc', title: d.f.meta.path }, d.top
        ? `${baseName(d.f.meta.path)}:1 (top of file${side === 'old' ? ', old' : ''})`
        : locText({ path: d.f.meta.path, lines: [d.start, d.end], side }, { old: true }))),
    h('div', { class: 'c-body' },
      d.stale ? h('div', { class: 'c-err', role: 'alert' }, 'These lines changed in the new diff. Select the lines again to comment; your text stays.') : null,
      h('div', { class: 'c-foot' }, ta,
        h('div', { class: 'c-btns' },
          h('button', { class: 'btn primary sm draft-save', 'data-action': 'draft.send', onclick: () => submitDraft(ta) }, 'Comment'),
          cancel))));
  syncDraft(node, d);
  return node;
}

// The draft's buttons and box from its state: while saving (as a reply
// posts, card.sendReply) the card is dimmed, the box read-only and the
// button reads 'Saving…'; a stale draft can't post until lines are
// picked again or come back.
function syncDraft(node, d) {
  const save = node.querySelector('.draft-save');
  node.classList.toggle('posting', !!d.saving);
  node.querySelector('textarea').readOnly = !!d.saving;
  for (const b of node.querySelectorAll('button')) b.disabled = !!d.saving;
  save.disabled = !!(d.saving || d.stale);
  save.textContent = d.saving ? 'Saving…' : 'Comment';
  setTip(save, d.stale ? 'Select the lines again first' : '');
}

// One save at a time, as a card runs one request (card.run): while it is
// in flight the box is read-only and the buttons disabled (syncDraft), so
// a double click or a repeated Ctrl+Enter makes one thread. The draft may
// be rebuilt meanwhile (retargetDraft): the state is the draft's, drawn on
// its current node.
async function run(d, fn) {
  if (d.saving) return null;
  const busy = (on) => {
    d.saving = on;
    if (S.draft === d && draftNode) syncDraft(draftNode, d);
  };
  busy(true);
  try {
    return await fn();
  } finally {
    busy(false);
  }
}

function submitDraft(ta) {
  const d = S.draft;
  const body = ta.value.trim(), wt = S.wt;
  if (!d || !body) return null;
  if (d.stale) return toast('These lines changed: select the lines again to comment.', '', null, { key: 'draft-stale' });
  return run(d, async () => {
    try {
      const th = await post('/api/threads', {
        wt,
        path: d.side === 'deletions' ? d.f.meta.oldPath || d.f.meta.path : d.f.meta.path,
        lines: [d.start, d.end],
        side: d.side === 'deletions' ? 'old' : 'new',
        body,
        rev: S.diff.target,
        base: S.diff.base,
      }, { target: S.diff.target });
      if (S.draft === d) closeDraft(); // not a draft opened since
      else if (textOf(wt, d.id).trim() === body) dropDraft(wt, d.id);
      if (S.wt !== wt) return;
      await loadThreads();
      // Outside the filter it shows first, marked 'outside filter'.
      if (th && th.id) openThread(th.id, { code: false });
    } catch (e) {
      toastError('Could not save the comment', e);
    }
  });
}
