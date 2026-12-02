// What the key layer shows: the which-key popup, the ? help and the status
// line (with the one '? keys' button). Built once by initHud().

import { h, put, editable } from '../dom.js';
import { locText, dirText } from '../fmt.js';
import { S } from '../state.js';
import { FILTERS, activeJob, jobRunning } from '../model.js';
import { turnText } from '../chips.js';
import { setHot } from '../ranges.js';
import { applyLayout } from '../layout.js';
import { K, L, WIN_NAME } from './state.js';
import { MAPS, GROUPS, usable, pretty, reset } from './dispatch.js';
import { curThread, treeKeyNow, noFiles } from './lists.js';
import { oldNew, curRow, selRange, noRows } from './cursor.js';

let wk = null, helpEl = null, sl = null, helpBox = null, helpClose = null, helpReturn = null;

export function initHud() {
  wk = h('div', { id: 'whichkey', hidden: true });
  // A modal dialog: focus goes in (the box itself, which scrolls) and comes
  // back on close; helpKey takes every key while it shows.
  helpEl = h('div', { id: 'keyhelp', hidden: true, onclick: (e) => { if (e.target === helpEl) toggleHelp(false); } });
  helpBox = h('div', { class: 'kh-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts', tabindex: '-1' });
  // The pointer's (and touch's) way out; keys close it too (helpKey).
  helpClose = h('button', { class: 'btn ghost sm icon kh-close', type: 'button', 'aria-label': 'Close keyboard shortcuts', title: 'Close (Esc)', onclick: () => toggleHelp(false) }, '×');
  helpEl.append(helpBox);
  // The status line's parts are built once and updated in place: status()
  // runs on every key and scroll frame.
  sl = {
    el: h('footer', { id: 'statusline' }),
    mode: h('span', { class: 'sl-mode' }),
    win: h('span', { class: 'sl-win' }),
    loc: h('span', { class: 'sl-loc' }),
    thread: h('span', { class: 'sl-thread', hidden: true }),
    threadText: document.createTextNode(''),
    threadHint: h('span', { class: 'sl-hint' }),
    max: h('span', { class: 'sl-max', title: 'Shift-Esc restores the layout', hidden: true }, 'MAXIMIZED'),
    pend: h('span', { class: 'sl-pend', hidden: true }),
    help: h('button', { class: 'sl-help', type: 'button', title: 'Keyboard shortcuts (?)', onclick: () => toggleHelp() }, '? keys'),
  };
  sl.thread.append(sl.threadText, sl.threadHint);
  sl.el.append(sl.mode, sl.win, sl.loc, sl.thread, h('span', { class: 'grow' }), sl.max, sl.pend, sl.help);
  document.body.append(wk, helpEl, sl.el);
}

export function whichKey(show) {
  if (!wk) return;
  if (!show || !K.pending.length) {
    wk.hidden = true;
    return;
  }
  const n = K.pending.length;
  const seen = new Map();
  for (const m of MAPS) {
    if (!usable(m) || m.toks.length <= n || !K.pending.every((x, i) => m.toks[i] === x)) continue;
    const next = m.toks[n];
    const prefix = K.pending.join('') + next;
    if (seen.has(next)) continue;
    seen.set(next, m.toks.length === n + 1 ? m.desc : '+' + (GROUPS[prefix] || 'more'));
  }
  put(wk,
    h('div', { class: 'wk-h' }, pretty(K.pending.join('')), GROUPS[K.pending.join('')] ? h('span', { class: 'muted' }, ' ' + GROUPS[K.pending.join('')]) : null),
    h('div', { class: 'wk-list' }, ...[...seen].map(([k, d]) => h('div', { class: 'wk-row' }, h('kbd', null, pretty(k)), h('span', { class: d.startsWith('+') ? 'wk-grp' : '' }, d)))));
  wk.hidden = false;
}

export function toggleHelp(show) {
  const was = K.help;
  K.help = show === undefined ? !K.help : show;
  helpEl.hidden = !K.help;
  if (!K.help) {
    if (was) {
      const back = helpReturn;
      helpReturn = null;
      if (back && back.isConnected && back !== document.body) back.focus({ preventScroll: true });
      else if (helpBox.contains(document.activeElement)) document.activeElement.blur();
    }
    return;
  }
  if (!was) helpReturn = document.activeElement;
  const secs = new Map();
  for (const m of MAPS) {
    if (m.alias) continue;
    if (!secs.has(m.sec)) secs.set(m.sec, []);
    secs.get(m.sec).push(m);
  }
  put(helpBox,
    h('div', { class: 'kh-top' },
      h('div', { class: 'kh-intro' }, h('b', null, 'Keys'), h('span', { class: 'muted small' }, `Counts work on motions (5j, 3]c, 42G). In a text box: Ctrl/⌘+Enter sends, Esc leaves it. Here: ${HELP_SCROLL_TEXT} scroll; any other key closes.`)),
      helpClose),
    h('div', { class: 'kh-cols' }, ...[...secs].map(([sec, ms]) => h('section', null, h('h4', null, sec),
      ...ms.map((m) => h('div', { class: 'kh-row' },
        h('span', { class: 'kh-keys' }, ...m.keys.map((k) => h('kbd', null, pretty(k)))),
        h('span', null, m.desc, m.modes === 'v' ? h('span', { class: 'muted' }, ' (visual)') : '', winNote(m))))))));
  helpBox.scrollTop = 0;
  helpBox.focus({ preventScroll: true });
}

// Where a binding works, when not in every window: '(diff)',
// '(files, threads)'.
function winNote(m) {
  if (!m.win || m.win.length === Object.keys(WIN_NAME).length) return '';
  return h('span', { class: 'muted' }, ` (${m.win.map((w) => WIN_NAME[w]).join(', ')})`);
}

// Every key while the help shows: Tab stays in it (between the box and its
// close button), the scrolling keys scroll it, a lone modifier does
// nothing, and any other key (? and Esc included) closes it without acting
// behind it. HELP_SCROLL_TEXT is the help's own hint for HELP_SCROLL.
const HELP_SCROLL = {
  j: 1, ArrowDown: 1, k: -1, ArrowUp: -1,
  PageDown: 'page', ' ': 'page', PageUp: '-page', Home: 'home', End: 'end',
};
const HELP_SCROLL_TEXT = 'j / k, ↓ / ↑, PageDown / PageUp, Space, Home / End';
export function helpKey(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
  e.preventDefault();
  if (e.key === 'Tab') return (document.activeElement === helpClose ? helpBox : helpClose).focus({ preventScroll: true });
  // Space on the close button presses it, as any non-scrolling key does.
  const how = e.target === helpClose && e.key === ' ' ? null : HELP_SCROLL[e.key];
  if (how && !e.ctrlKey) {
    const page = helpBox.clientHeight * 0.9;
    if (how === 'home') helpBox.scrollTop = 0;
    else if (how === 'end') helpBox.scrollTop = helpBox.scrollHeight;
    else helpBox.scrollBy({ top: how === 'page' ? page : how === '-page' ? -page : how * 40 });
    return;
  }
  reset();
  toggleHelp(false);
  status();
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

export function status() {
  if (!sl) return;
  const insert = editable(document.activeElement);
  const mode = insert ? 'INSERT' : K.visual ? 'VISUAL' : 'NORMAL';
  let loc = '';
  if (L.win === 'diff' && !curRow()) {
    loc = noRows();
  } else if (L.win === 'diff' && K.c) {
    if (K.c.kind === 'folder') loc = dirText(K.c.dir);
    else if (K.c.kind === 'file') loc = K.c.path;
    else {
      // The lines c / y would take (visual: on the anchor's side).
      const row = curRow();
      const r = row && row.kind === 'line' ? selRange(row) : { start: K.c.line, end: K.c.line, side: K.c.side };
      loc = locText({ path: K.c.path, lines: [r.start, r.end], side: oldNew(r.side) }, { full: true, old: true });
    }
  } else if (L.win === 'tree') {
    const k = treeKeyNow();
    loc = !k ? noFiles() : k.startsWith('d:') ? dirText(k.slice(2)) : k.slice(2);
  } else if (L.win === 'threads') {
    loc = `filter: ${(FILTERS.find((x) => x[0] === S.filter) || [])[1] || ''}`;
  }
  const t = insert ? null : curThread();
  setHot('key', t ? t.id : null);
  applyLayout();
  document.body.dataset.mode = mode.toLowerCase();
  setText(sl.mode, mode);
  sl.mode.className = 'sl-mode sl-' + mode.toLowerCase();
  setText(sl.win, WIN_NAME[L.win]);
  setText(sl.loc, loc);
  sl.loc.title = loc;
  sl.thread.hidden = !t;
  if (t) {
    // While a run is on its way only what still applies is hinted: a
    // reply before it starts; nothing while it runs (the job bar stops it).
    const job = activeJob(S, t.id);
    sl.threadText.textContent = `${t.id} · ${job ? (jobRunning(job) ? 'Claude running' : 'Claude queued') : turnText(t)}`;
    setText(sl.threadHint, job ? (jobRunning(job) ? '' : 'r reply') : t.status === 'open' ? 'r reply · s resolve · a ask' : 'u reopen · r reply');
  }
  sl.max.hidden = !L.max;
  const pend = K.count + pretty(K.pending.join(''));
  sl.pend.hidden = !pend;
  setText(sl.pend, pend);
}
