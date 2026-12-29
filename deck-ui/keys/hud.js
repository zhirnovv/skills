// What the key layer shows: the which-key popup, the ? help and the status
// line (with the one '? keys' button). Built once by initHud().

import { h, put, editable } from '../dom.js';
import { locText, dirText } from '../fmt.js';
import { S, on } from '../state.js';
import { FILTERS } from '../model.js';
import { turnText } from '../chips.js';
import { setHot } from '../ranges.js';
import { applyLayout } from '../layout.js';
import { K, L, WIN_NAME } from './state.js';
import { MAPS, GROUPS, usable, pretty, reset, essentials } from './dispatch.js';
import { curThread, treeKeyNow, noFiles } from './lists.js';
import { branchAt } from './branch.js';
import { oldNew, curRow, selRange, noRows } from './cursor.js';

let wk = null, helpEl = null, sl = null, helpBox = null, helpClose = null, helpReturn = null;
let allOpen = false, query = ''; // the help's All keys section, as left this session

export function initHud() {
  on('status', status);
  on('which-key', whichKey);
  on('help', toggleHelp);
  on('help-key', helpKey);
  wk = h('div', { id: 'whichkey', hidden: true });
  // A modal dialog: focus goes in (the box itself, which scrolls) and comes
  // back on close; helpKey takes every key while it shows.
  helpEl = h('div', { id: 'keyhelp', hidden: true, onclick: (e) => { if (e.target === helpEl) toggleHelp(false); } });
  helpBox = h('div', { class: 'kh-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Keyboard shortcuts', tabindex: '-1' });
  // The pointer's (and touch's) way out; keys close it too (helpKey).
  helpClose = h('button', { class: 'btn ghost sm icon kh-close', type: 'button', 'aria-label': 'Close keyboard shortcuts', dataset: { tip: 'Close' }, onclick: () => toggleHelp(false) }, '×');
  helpEl.append(helpBox);
  // Tab stays in the dialog, a text box (the search) included: dispatch
  // leaves a text box's keys alone, so this listener does it.
  helpBox.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const stops = [helpBox, ...helpBox.querySelectorAll('button, summary, input')].filter((x) => x.offsetParent !== null || x === helpBox);
    const i = stops.indexOf(document.activeElement);
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus({ preventScroll: true });
  });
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
    keys: h('span', { class: 'sl-keys' }),
    max: h('span', { class: 'sl-max', 'data-action': 'layout.maximize', hidden: true }, 'MAXIMIZED'),
    pend: h('span', { class: 'sl-pend', hidden: true }),
    help: h('button', { class: 'sl-help', type: 'button', 'data-action': 'help', onclick: () => toggleHelp() }, '? keys'),
  };
  sl.thread.append(sl.threadText, sl.threadHint);
  sl.el.append(sl.mode, sl.win, sl.loc, sl.thread, sl.keys, h('span', { class: 'grow' }), sl.max, sl.pend, sl.help);
  document.body.append(wk, helpEl, sl.el);
}

function whichKey(show) {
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
  // A short card of the keys a review needs (the bindings marked
  // essential, dispatch.essentials), then every binding under All keys,
  // folded, with a search.
  const ess = essentials();
  const secs = new Map();
  for (const m of MAPS) {
    if (m.alias) continue;
    if (!secs.has(m.sec)) secs.set(m.sec, []);
    secs.get(m.sec).push(m);
  }
  const search = h('input', { type: 'search', class: 'kh-search', placeholder: 'Search keys and what they do', 'aria-label': 'Search keys', autocomplete: 'off', value: query });
  const empty = h('p', { class: 'muted small kh-none', hidden: true }, 'No key matches.');
  const cols = h('div', { class: 'kh-cols' }, ...[...secs].map(([sec, ms]) => h('section', null, h('h4', null, sec),
    ...ms.map((m) => h('div', { class: 'kh-row', dataset: { find: `${m.keys.map(pretty).join(' ')} ${m.keys.join(' ')} ${m.desc} ${sec}`.toLowerCase() } },
      h('span', { class: 'kh-keys' }, ...m.keys.map((k) => h('kbd', null, pretty(k)))),
      h('span', null, m.desc, m.modes === 'v' ? h('span', { class: 'muted' }, ' (visual)') : '', winNote(m)))))));
  const all = h('details', { class: 'kh-all', open: allOpen || !!query || null },
    h('summary', null, h('b', null, 'All keys'), h('span', { class: 'muted small' }, ` ${MAPS.filter((m) => !m.alias).length} bindings`)),
    h('div', { class: 'kh-find' }, search),
    empty, cols);
  all.addEventListener('toggle', () => { allOpen = all.open; });
  const filter = () => {
    query = search.value;
    const q = query.trim().toLowerCase();
    let shown = 0;
    for (const sec of cols.children) {
      let n = 0;
      for (const r of sec.querySelectorAll('.kh-row')) {
        r.hidden = !!q && !r.dataset.find.includes(q);
        if (!r.hidden) n++;
      }
      sec.hidden = !n;
      shown += n;
    }
    empty.hidden = !!shown;
  };
  search.addEventListener('input', filter);
  // Esc in the search clears it, then closes the help (dispatch would only
  // leave the box).
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (search.value) {
      search.value = '';
      filter();
    } else {
      toggleHelp(false);
      status();
    }
  });
  filter();
  put(helpBox,
    h('div', { class: 'kh-top' },
      h('div', { class: 'kh-intro' }, h('b', null, 'Keys'), h('span', { class: 'muted small' }, `Hover a button to see its key. Counts work on motions (5j, 3]c). Here: / searches, ${HELP_SCROLL_TEXT} scroll; any other key closes.`)),
      helpClose),
    h('section', { class: 'kh-ess', 'aria-label': 'Essentials' },
      h('h4', null, 'Essentials'),
      h('div', { class: 'kh-ess-grid' }, ...ess.map((a) => h('div', { class: 'kh-row' },
        h('span', { class: 'kh-keys' }, ...a.keys.slice(0, 2).map((k) => h('kbd', null, pretty(k)))),
        h('span', null, a.tip))))),
    all);
  helpBox.scrollTop = 0;
  helpBox.focus({ preventScroll: true });
}

// The help's search: open All keys and type there.
function findKeys() {
  const all = helpBox.querySelector('.kh-all');
  if (!all) return;
  all.open = true;
  const s = all.querySelector('.kh-search');
  s.focus({ preventScroll: true });
  s.select();
}

// Where a binding works, when not in every window: '(diff)',
// '(files, threads)'.
function winNote(m) {
  if (!m.win || m.win.length === Object.keys(WIN_NAME).length) return '';
  return h('span', { class: 'muted' }, ` (${m.win.map((w) => WIN_NAME[w]).join(', ')})`);
}

// Every key while the help shows (but in its search box): Tab stays in it
// (initHud's listener), / goes to the search, Enter and Space on the All
// keys summary fold it, the scrolling keys scroll it, a lone modifier does
// nothing, and any other key (? and Esc included) closes it without acting
// behind it. HELP_SCROLL_TEXT is the help's own hint for HELP_SCROLL.
const HELP_SCROLL = {
  j: 1, ArrowDown: 1, k: -1, ArrowUp: -1,
  PageDown: 'page', ' ': 'page', PageUp: '-page', Home: 'home', End: 'end',
};
const HELP_SCROLL_TEXT = 'j / k, ↓ / ↑, PageDown / PageUp, Space, Home / End';
export function helpKey(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return;
  if (e.key === 'Tab') return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.tagName === 'SUMMARY') return;
  e.preventDefault();
  if (e.key === '/') return findKeys();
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

// The keys worth knowing where you are, in the order you would reach for them.
const HOME = '~ home';
const HINTS = {
  commits: ['j/k move', '} next part', 'l unfold', 'Enter open', '/ search', 'A artifacts'],
  structure: ['j/k move', 'Enter open', 'a read all', 'c comment', '- up', HOME],
  diff: ['j/k move', ']f next file', 'J/K commits', 'x viewed', 'c comment', 'gt tabs', 'h back', HOME],
  tab: ['j/k move', 'gt next tab', 'h back', HOME],
  tree: ['j/k move', 'Enter open', 'x viewed', '/ filter', 'e hide', HOME],
  threads: ['j/k move', 'Enter go to code', 'f filter', 't hide', HOME],
  visual: ['j/k extend', 'c comment', 'y copy', 'Esc cancel'],
  insert: ['Esc leave'],
  reader: ['j/k next page', 'e done', 'c copy link', '/ find', 'f focus', 'A code', HOME],
};

function hints(at) {
  if (sl.keys.dataset.at === at) return;
  sl.keys.dataset.at = at;
  put(sl.keys, ...HINTS[at].map((x) => {
    const [key, ...words] = x.split(' ');
    return h('span', null, h('b', null, key), ' ' + words.join(' '));
  }));
}

export function status() {
  if (!sl) return;
  const insert = editable(document.activeElement);
  const mode = insert ? 'INSERT' : K.visual ? 'VISUAL' : 'NORMAL';
  let loc = '';
  const reader = document.getElementById('reader').open;
  const graph = S.commits && L.win === 'diff';
  const structure = S.structure && L.win === 'diff';
  if (reader) {
    loc = '';
  } else if (graph) {
    loc = branchAt();
  } else if (structure) {
    loc = S.structurePath || '';
  } else if (L.win === 'diff' && !curRow()) {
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
  const t = insert || reader || graph || structure ? null : curThread();
  setHot('key', t ? t.id : null);
  applyLayout();
  document.body.dataset.mode = mode.toLowerCase();
  setText(sl.mode, mode);
  sl.mode.className = 'sl-mode sl-' + mode.toLowerCase();
  setText(sl.win, reader ? 'artifacts' : graph ? 'commits' : structure ? 'files' : WIN_NAME[L.win]);
  setText(sl.loc, loc);
  sl.loc.title = loc;
  sl.thread.hidden = !t;
  sl.keys.hidden = !!t; // a thread brings its own
  hints(insert ? 'insert' : reader ? 'reader' : K.visual ? 'visual' : graph ? 'commits' : structure ? 'structure' : L.win !== 'diff' ? L.win : S.tab ? 'tab' : 'diff');
  if (t) {
    sl.threadText.textContent = `${t.id} · ${turnText(t)}`;
    setText(sl.threadHint, 'Enter open · yy copy its name · w then / now');
  }
  sl.max.hidden = !L.max;
  const pend = K.count + pretty(K.pending.join(''));
  sl.pend.hidden = !pend;
  setText(sl.pend, pend);
}
