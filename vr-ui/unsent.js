// Text typed and not sent, kept when what it was typed in goes away: a
// worktree switch or one deleted / removed, a thread that left the list
// (a checkout), a draft whose file left the diff. It lands on one shelf at
// the top of the threads panel, read-only, to copy, until dismissed.
// Every teardown path calls shelve(); none drops text silently, and a
// reload or a closed tab asks first and keeps them for the tab
// (initUnsent).

import { $, h, put, copyText } from './dom.js';
import { S } from './state.js';
import { baseName } from './fmt.js';
import { toast } from './toast.js';
import { draftText } from './composer.js';
import { setPane } from './layout.js';

let items = []; // [{label, text, why}]

// list plus each of more whose text it doesn't hold yet (the same text once).
function withNew(list, more) {
  const out = [...list];
  for (const u of more) if (!out.some((x) => x.text === u.text)) out.push(u);
  return out;
}

// The draft's and every reply box's text not yet sent: [{label, text, tid?}].
export function unsentTexts({ draft = true, cards = [...S.cards.keys()] } = {}) {
  const out = [];
  const d = draft ? draftText().trim() : '';
  if (d) out.push({ label: S.draft && S.draft.f ? `New comment on ${baseName(S.draft.f.meta.path)}` : 'New comment', text: d });
  for (const tid of cards) {
    const c = S.cards.get(tid);
    const t = c && c.box && c.box.value.trim();
    if (t) out.push({ label: `Reply on ${tid}`, text: t, tid });
  }
  return out;
}

// Keep list ([{label, text, why?}]) on the shelf; why says what happened
// (an item's own why wins).
export function shelve(list, why) {
  if (!list.length) return;
  items = withNew(items, list.map((u) => ({ ...u, why: u.why || why })));
  if (S.layout.hidden.right) setPane('right', true);
  render();
}

// Leaving the page (reload, close, navigation) with text typed and not
// sent: the browser asks first (beforeunload), and when the page goes
// anyway the texts, and what the shelf held, are kept for this tab
// (sessionStorage) and come back on the shelf after a reload.
const SAVED = 'vr:unsent';

export function initUnsent() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(SAVED) || '[]');
    sessionStorage.removeItem(SAVED);
    if (Array.isArray(saved)) shelve(saved.filter((u) => u && typeof u.text === 'string'), 'typed before the page reloaded');
  } catch {
    /* storage blocked: nothing kept */
  }
  window.addEventListener('beforeunload', (e) => {
    if (!unsentTexts().length) return;
    e.preventDefault();
    e.returnValue = '';
  });
  window.addEventListener('pagehide', () => {
    const list = withNew(items, unsentTexts());
    try {
      if (list.length) sessionStorage.setItem(SAVED, JSON.stringify(list));
      else sessionStorage.removeItem(SAVED);
    } catch {
      /* storage blocked or full: the prompt was the warning */
    }
  });
}

async function copy(u) {
  if (await copyText(u.text)) toast(`Copied: ${u.label}`, '', null, { key: 'unsent-copy' });
  else toast('Could not copy: select the text and copy it', 'err');
}

function render() {
  const slot = $('#unsent-slot');
  if (!items.length) return put(slot);
  put(slot, h('div', { class: 'card unsent', role: 'region', 'aria-label': 'Text not sent' },
    h('div', { class: 'c-head' },
      h('span', { class: 'draft-title' }, 'Not sent'),
      h('span', { class: 'muted small grow' }, 'Kept so you can copy it'),
      h('button', { class: 'btn sm ghost', title: 'Drop this text', onclick: () => { items = []; render(); } }, 'Dismiss')),
    h('div', { class: 'c-body unsent-list' },
      ...items.map((u) => h('div', { class: 'unsent-item' },
        h('div', { class: 'unsent-meta' },
          h('span', { class: 'unsent-what' }, h('b', null, u.label), h('span', { class: 'muted' }, ` · ${u.why}`)),
          h('button', { class: 'btn sm', onclick: () => copy(u) }, 'Copy')),
        h('textarea', { class: 'c-reply', readonly: true, rows: String(Math.min(6, u.text.split('\n').length + 1)) }, u.text))))));
}
