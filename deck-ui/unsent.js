// Drafts (drafts.js) with no box open for them, on one shelf at the top of
// the threads panel: a closed comment, a comment
// whose file left the diff, and those of a worktree that is gone. Each can
// be continued, copied or discarded. Nothing leaves it on its own.

import { $, h, put, copyText } from './dom.js';
import { S, on, emit } from './state.js';
import { baseName } from './fmt.js';
import { toast } from './toast.js';
import { allDrafts, dropDraft, onOtherTab, saveDraft, unsaved } from './drafts.js';
import { closeDraft, resumeDraft } from './composer.js';
import { setPane } from './layout.js';

// Whether d has a box on screen: the composer, or its open thread.
function hasBox(d) {
  if (d.wt !== S.wt || S.gone) return false;
  return !!S.draft && S.draft.id === d.key;
}

function shelved() {
  const listed = new Set(S.worktrees.map((w) => w.path));
  return allDrafts().filter((d) => !hasBox(d) &&
    (d.wt === S.wt || (S.repo && d.repo === S.repo && !listed.has(d.wt))));
}

// reveal: something just lost its box, so the shelf must be seen.
function renderShelf({ reveal } = {}) {
  const items = shelved();
  if (reveal && items.length && S.layout.hidden.right) setPane('right', true);
  // With the panel shut, its button says that something waits there.
  $('#kept').hidden = !items.length;
  put($('#unsent-slot'), items.length ? h('div', { class: 'card unsent', role: 'region', 'aria-label': 'Text not sent' },
    h('div', { class: 'c-head' },
      h('span', { class: 'draft-title' }, 'Not sent'),
      h('span', { class: 'muted small grow' }, 'Kept until you send or discard it')),
    h('div', { class: 'c-body unsent-list' }, ...items.map(row))) : null);
}

function row(d) {
  const here = d.wt === S.wt && !S.gone;
  // Replies are given in the terminal now: one typed here before is kept to copy.
  const resume = here && !/^(old|reply):/.test(d.key);
  return h('div', { class: 'unsent-item' },
    h('div', { class: 'unsent-meta' },
      h('span', { class: 'unsent-what' }, h('b', null, d.label), here ? null : h('span', { class: 'muted' }, ` · ${baseName(d.wt)}`)),
      resume && h('button', { class: 'btn sm', onclick: () => resumeOne(d) }, 'Continue'),
      h('button', { class: 'btn sm', onclick: () => copy(d) }, 'Copy'),
      h('button', { class: 'btn sm ghost', onclick: () => { dropDraft(d.wt, d.key); renderShelf(); } }, 'Discard')),
    h('textarea', { class: 'c-reply', readonly: true, 'aria-label': d.label, rows: String(Math.min(6, d.text.split('\n').length + 1)) }, d.text));
}

function resumeOne(d) {
  if (d.key.startsWith('line:')) return resumeDraft(d);
  emit(d.key.startsWith('answer:') ? 'resume-answer' : 'resume-comment', d);
}

async function copy(d) {
  if (await copyText(d.text)) toast(`Copied: ${d.label}`, '', null, { key: 'unsent-copy' });
  else toast('Could not copy: select the text and copy it', 'err');
}

export function initUnsent() {
  // Text an older Deck kept for this tab only.
  try {
    const old = JSON.parse(sessionStorage.getItem('deck:unsent') || '[]');
    sessionStorage.removeItem('deck:unsent');
    if (Array.isArray(old) && S.wt) {
      old.forEach((u, i) => u && typeof u.text === 'string' &&
        saveDraft({ wt: S.wt, key: `old:${Date.now()}-${i}`, label: u.label || 'Comment', text: u.text }));
    }
  } catch {
    /* storage blocked: nothing kept */
  }
  for (const e of ['threads', 'open-thread', 'draft', 'reset']) on(e, () => renderShelf());
  on('drafts', (o) => renderShelf(o));
  // Sent or discarded in another tab: gone here too.
  onOtherTab((before, after) => {
    const d = after || before;
    if (d && d.wt === S.wt) {
      if (!after && S.draft && S.draft.id === d.key) closeDraft();
    }
    renderShelf();
  });
  // Drafts are saved as they are typed. The browser asks only when it
  // refused to store one.
  window.addEventListener('beforeunload', (e) => {
    if (!unsaved()) return;
    e.preventDefault();
    e.returnValue = '';
  });
}
