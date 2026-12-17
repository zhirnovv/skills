// Turning keydown events into bindings: tokens, counts, pending sequences
// (with a which-key popup), and the keymap table MAPS that
// bindings.js fills and the help is generated from.

import { editable, isToggle } from '../dom.js';
import { toast } from '../toast.js';
import { menuItems } from '../menu.js';
import { K, L } from './state.js';
import { whichKey, status, helpKey } from './hud.js';

const NAMED = { ' ': '<Space>', Enter: '<CR>', Escape: '<Esc>', ArrowDown: '<Down>', ArrowUp: '<Up>', ArrowLeft: '<Left>', ArrowRight: '<Right>', Tab: '<Tab>', Backspace: '<BS>' };

export function token(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(e.key)) return null;
  if (e.ctrlKey) return e.key.length === 1 ? `<C-${e.key.toLowerCase()}>` : null;
  if (NAMED[e.key]) return NAMED[e.key];
  return e.key.length === 1 ? e.key : null;
}

export function toks(s) {
  return s.match(/<[^>]+>|./g);
}

export function pretty(seq) {
  return seq.replace(/<Space>/g, '␣ ').replace(/<C-CR>/g, 'Ctrl-⏎').replace(/<S-CR>/g, 'Shift-⏎').replace(/<CR>/g, '⏎').replace(/<S-Esc>/g, 'Shift-Esc').replace(/<Esc>/g, 'Esc').replace(/<C-(.)>/g, 'Ctrl-$1').replace(/<Down>/g, '↓').replace(/<Up>/g, '↑').trim();
}

export const GROUPS = {
  '<Space>': 'leader', '<Space>c': 'commits', g: 'go', d: 'clear', z: 'fold / view', ']': 'next', '[': 'previous',
  s: 'resolve / reopen thread', y: 'yank',
};

export const MAPS = [];
// Every binding with an id, by id: the one source the UI's tooltips
// (tooltip.js), the help's essentials card and the tests read. One id may
// stand for several bindings (per window, per mode): its keys are theirs
// together, its tip and description the first one's.
export const ACTIONS = new Map();

// keys: one sequence or several (the first is shown, the rest are aliases).
// opt.modes: 'n', 'v' or 'nv'; opt.win: the windows it applies to;
// opt.displayOnly: listed in the help, handled elsewhere (never dispatched);
// opt.id: the action id a control names in data-action (tooltip.js);
// opt.tip: the short label a tooltip and the essentials card show (else
// the description); opt.essential: its place in the help's essentials card.
export function map(keys, sec, desc, run, opt = {}) {
  const all = [].concat(keys);
  for (const k of all) {
    MAPS.push({ seq: k, toks: toks(k), sec, desc, run, modes: opt.modes || 'n', win: opt.win, displayOnly: !!opt.displayOnly, alias: k !== all[0], keys: all, id: opt.id, essential: opt.essential });
  }
  if (!opt.id) return;
  const a = ACTIONS.get(opt.id);
  if (!a) {
    ACTIONS.set(opt.id, { id: opt.id, sec, desc, tip: opt.tip || desc, keys: [...all], modes: opt.modes || 'n', win: opt.win || null, essential: opt.essential || 0 });
    return;
  }
  for (const k of all) if (!a.keys.includes(k)) a.keys.push(k);
  a.win = a.win && opt.win ? [...new Set([...a.win, ...opt.win])] : null;
  if (!a.modes.includes('n') && (opt.modes || 'n').includes('n')) a.modes = 'n' + a.modes;
}

// The binding an id names: {id, sec, desc, tip, keys, modes, win,
// essential}, or null.
export const action = (id) => ACTIONS.get(id) || null;

// The essentials card's actions, in their order.
export const essentials = () => [...ACTIONS.values()].filter((a) => a.essential).sort((a, b) => a.essential - b.essential);

// How a screen reader should say a key sequence: 'Shift J', 'Space c p'.
export function spoken(seq) {
  return toks(seq).map((t) => {
    const m = /^<(?:([CS])-)?(.+)>$/.exec(t);
    if (m) {
      const name = { Space: 'Space', CR: 'Enter', Esc: 'Escape', Down: 'Down arrow', Up: 'Up arrow' }[m[2]] || m[2];
      return (m[1] === 'C' ? 'Control ' : m[1] === 'S' ? 'Shift ' : '') + name;
    }
    return /^[A-Z]$/.test(t) ? `Shift ${t}` : t;
  }).join(' ');
}

export function usable(m) {
  if (m.displayOnly) return false;
  if (!m.modes.includes(K.visual ? 'v' : 'n')) return false;
  return !m.win || m.win.includes(L.win);
}

// A sequence with no complete match waits, its which-key popup open, until
// the next key, Esc, or a mouse click (index.js) drops or completes it.
const AMBIGUOUS_MS = 600; // 'd' vs 'dd': the complete one runs after this
const WHICHKEY_MS = 350;
let timer = null, wkTimer = null;

// Drop any pending sequence and count (and the which-key popup).
export function reset() {
  clearTimeout(timer);
  clearTimeout(wkTimer);
  timer = wkTimer = null;
  const had = K.pending.length || K.count;
  K.pending = [];
  K.count = '';
  whichKey(false);
  return had;
}

function run(m) {
  const had = !!K.count;
  const n = K.count ? parseInt(K.count, 10) : 1;
  reset();
  try {
    m.run(n, had);
  } catch (e) {
    console.error(e);
    toast(String(e.message || e), 'err');
  }
  status();
}

export function onKey(e) {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey) return;
  const t = e.target;
  if (e.key === 'Escape' && document.querySelector('#top :popover-open')) return;
  if (editable(t)) {
    // Typing never finishes a sequence started outside the box.
    if (reset()) status();
    if (e.key === 'Escape') {
      e.preventDefault();
      t.blur();
    }
    return;
  }
  if (t && t.closest && t.closest('.menu-list, .glist') && menuKeys(e, t)) return;
  // The ? help is a modal dialog: it takes every key (hud.helpKey).
  if (K.help) return helpKey(e);
  const tok = token(e);
  // A focused (closed) <select>, e.g. after <Space>w: arrows and letters
  // would change it natively. Leave it and treat the key as a normal key.
  if (t && t.tagName === 'SELECT' && e.key !== 'Tab' && !nativeKey(t, tok)) {
    e.preventDefault();
    t.blur();
    if (tok === '<Esc>') return status();
  }
  if (!tok) return;
  // A focused control keeps the keys that press it (nativeKey).
  if (nativeKey(t, tok)) {
    if (reset()) status();
    // Enter does not toggle a checkbox natively; in vr it does.
    if (tok === '<CR>' && isToggle(t)) {
      e.preventDefault();
      t.click();
    }
    return;
  }
  // Esc with a count or sequence pending cancels just that.
  if (tok === '<Esc>' && (K.pending.length || K.count)) {
    e.preventDefault();
    reset();
    status();
    return;
  }
  if (!K.pending.length && /^[0-9]$/.test(tok) && (tok !== '0' || K.count)) {
    e.preventDefault();
    K.count += tok;
    status();
    return;
  }
  const pend = [...K.pending, tok];
  const cands = MAPS.filter((m) => usable(m) && pend.every((x, i) => m.toks[i] === x));
  if (!cands.length) {
    const was = K.pending.length;
    reset();
    status();
    if (was) e.preventDefault();
    return;
  }
  e.preventDefault();
  clearTimeout(timer);
  clearTimeout(wkTimer);
  K.pending = pend;
  const exact = cands.find((m) => m.toks.length === pend.length);
  const longer = cands.some((m) => m.toks.length > pend.length);
  if (exact && !longer) return run(exact);
  if (exact) timer = setTimeout(() => run(exact), AMBIGUOUS_MS);
  wkTimer = setTimeout(() => whichKey(true), WHICHKEY_MS);
  status();
}

// The keys a focused control handles itself: Space and Enter on a button,
// a menu's summary, a select or a checkbox; Enter on a link or an input.
// Not on the tree and thread-list rows (CURSOR_ROWS): those are the
// windows' cursors, and there the key layer decides (Space is the leader).
export const CURSOR_ROWS = '#tree button[data-k], #convs .crow';
function nativeKey(t, tok) {
  if (!t || !t.matches || t.matches(CURSOR_ROWS)) return false;
  if (tok === '<Space>') return isToggle(t) || t.matches('button, summary, select');
  if (tok === '<CR>') return t.matches('button, summary, select, a, input');
  return false;
}

// j/k and the arrows inside a dropdown (a card's menus) or the commit
// graph, over the items menu.menuItems can reach; Enter and Space press
// the focused item natively, Shift-Enter shift-clicks it (a graph range).
function menuKeys(e, t) {
  const btns = menuItems(t.closest('.menu-list, .glist'));
  if (!btns.length) return false;
  const i = btns.indexOf(t);
  if (e.key === 'j' || e.key === 'ArrowDown') btns[Math.min(i + 1, btns.length - 1)].focus();
  else if (e.key === 'k' || e.key === 'ArrowUp') btns[Math.max(i - 1, 0)].focus();
  else if (e.key === 'Home' || e.key === 'End') btns[e.key === 'Home' ? 0 : btns.length - 1].focus();
  else if (e.key === 'Enter' && e.shiftKey) t.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  else return false; // Esc: menu.initMenus closes the menu before this runs
  e.preventDefault();
  return true;
}
