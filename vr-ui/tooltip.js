// The tooltips of the page's controls, generated from the key registry
// (keys/dispatch.ACTIONS). A control that a key also works names its
// action: data-action="commit.older" (several, space-separated, one row
// each); its tooltip is the action's short label and its keys as <kbd>
// chips ("Older commit  J"), so a rebound key shows everywhere at once and
// no title spells a key by hand. data-tip adds a line of its own (the
// commit it goes to, why it is disabled); an element with only data-tip
// gets the same tooltip with that line alone. setTip writes it.
//
// One tooltip element (#vr-tip, role=tooltip) serves the page: it shows
// TIP_MS after the pointer rests on a control, at once when keyboard focus
// lands on one (:focus-visible; not on a text box, whose own text would be
// covered), and hides on Esc, a scroll, a click, the pointer or focus
// leaving, or the control leaving the page. While it shows, the control
// (and a focused control inside it, the Viewed checkbox in its label)
// is aria-describedby it, so a screen reader hears it once, as the
// description; a label that only repeats the control's name, and the
// <kbd> glyphs, are hidden from it (the keys are read out in words). These
// controls carry no title: the native one would show too.

import { h, put, editable } from './dom.js';
import { action, pretty, spoken } from './keys/dispatch.js';
import { WIN_NAME } from './keys/state.js';

const TIP_MS = 300;
const WARM_MS = 400; // moving on from a shown tooltip shows the next at once
const GAP = 6, EDGE = 8, ROW_W = 200;
const SEL = '[data-action], [data-tip]';

let tip = null, anchor = null, timer = 0, poll = 0, sig = '', how = null, lastHide = 0, muted = null;
const described = new Set();

// The detail line of a control's tooltip ('' or null drops it).
export function setTip(el, text) {
  if (!el) return el;
  if (text) el.dataset.tip = text;
  else delete el.dataset.tip;
  if (el === anchor) refresh();
  return el;
}

// The text a key layer toast can repeat (a disabled control's reason).
export const tipText = (el) => (el && el.dataset.tip) || '';

export function initTooltips() {
  tip = h('div', { id: 'vr-tip', role: 'tooltip', hidden: true });
  document.body.append(tip);
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType && e.pointerType !== 'mouse') return;
    const el = target(e.target);
    if (el === anchor && how) return;
    if (!el) return;
    if (el === muted) return;
    clearTimeout(timer);
    // Moving from one control to the next while a tooltip shows (or just
    // hid) skips the wait, as native tooltips do.
    const warm = anchor || Date.now() - lastHide < WARM_MS;
    if (warm) return show(el, 'hover');
    timer = setTimeout(() => show(el, 'hover'), TIP_MS);
  });
  document.addEventListener('pointerout', (e) => {
    const el = target(e.target);
    if (!el || (e.relatedTarget && el.contains(e.relatedTarget))) return;
    if (el === muted) muted = null;
    clearTimeout(timer);
    if (el === anchor && how === 'hover') hide();
  });
  document.addEventListener('focusin', (e) => {
    const el = target(e.target);
    if (!el || editable(e.target) || !e.target.matches(':focus-visible')) return;
    clearTimeout(timer);
    show(el, 'focus');
  });
  document.addEventListener('focusout', (e) => {
    if (anchor && how === 'focus' && anchor.contains(e.target) && !anchor.contains(e.relatedTarget)) hide();
  });
  // A click (or a touch) means the control is known: no tooltip until the
  // pointer leaves it.
  document.addEventListener('pointerdown', (e) => {
    clearTimeout(timer);
    muted = target(e.target);
    if (anchor) hide();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!anchor) return;
    // Esc hides it, and does what it does besides (it is not taken).
    if (e.key === 'Escape') {
      muted = anchor;
      hide();
    }
  }, true);
  window.addEventListener('scroll', () => { clearTimeout(timer); if (anchor) hide(); }, { capture: true, passive: true });
  window.addEventListener('resize', () => { if (anchor) hide(); });
  window.addEventListener('blur', () => { clearTimeout(timer); if (anchor) hide(); });
}

function target(t) {
  const el = t && t.closest ? t.closest(SEL) : null;
  return el && (el.dataset.action || el.dataset.tip) ? el : null;
}

function show(el, kind) {
  if (!el.isConnected) return;
  if (anchor && anchor !== el) undescribe();
  anchor = el;
  how = kind;
  sig = '';
  refresh();
  if (!anchor) return;
  clearInterval(poll);
  // The control may be rebuilt or lose its tooltip under the tooltip (a
  // re-render, a live update): it follows, or hides.
  poll = setInterval(() => {
    if (!anchor || !anchor.isConnected || anchor.hidden) return hide();
    refresh();
  }, 250);
}

export function hide() {
  clearTimeout(timer);
  clearInterval(poll);
  if (!tip) return;
  if (anchor) lastHide = Date.now();
  undescribe();
  anchor = null;
  how = null;
  sig = '';
  tip.hidden = true;
}

function undescribe() {
  for (const el of described) {
    const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter((x) => x && x !== 'vr-tip');
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  }
  described.clear();
}

function describe(el) {
  const ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
  if (!ids.includes('vr-tip')) el.setAttribute('aria-describedby', [...ids, 'vr-tip'].join(' '));
  described.add(el);
}

// The rows a control's tooltip shows: one per known action, then its own
// line. Exported for the tests' sake (tooltip.test.mjs reads the shape).
export function tipRows(el) {
  const acts = (el.dataset.action || '').split(/\s+/).filter(Boolean).map(action).filter(Boolean);
  return { acts, detail: el.dataset.tip || '' };
}

function refresh() {
  const el = anchor;
  if (!el) return;
  const { acts, detail } = tipRows(el);
  const s = acts.map((a) => a.id + a.keys.join()).join('|') + '\n' + detail;
  if (!acts.length && !detail) return hide();
  if (s === sig) return place(el);
  sig = s;
  const name = accName(el);
  put(tip,
    ...acts.map((a) => h('div', { class: 'tip-row' },
      h('span', { class: 'tip-label', 'aria-hidden': same(a.tip, name) ? 'true' : null }, a.tip, where(a)),
      keysEl(a.keys))),
    detail ? h('div', { class: 'tip-detail', 'aria-hidden': same(detail, name) ? 'true' : null }, detail) : null);
  tip.hidden = false;
  describe(el);
  const f = document.activeElement;
  if (f && f !== el && el.contains(f)) describe(f);
  place(el);
}

// The keys of one action: at most three sequences as <kbd> chips, read
// out in words ('Shift J or Space c p').
function keysEl(keys) {
  const ks = keys.slice(0, 3);
  return h('span', { class: 'tip-keys' },
    h('span', { class: 'sr-only' }, `, keys: ${ks.map(spoken).join(' or ')}`),
    ...ks.flatMap((k, i) => [i ? h('span', { class: 'tip-or', 'aria-hidden': 'true' }, 'or') : null,
      h('kbd', { 'aria-hidden': 'true' }, pretty(k))]));
}

// Where a binding works, when it is one window only: '(files)'.
function where(a) {
  const v = a.modes === 'v' ? 'visual' : '';
  const w = a.win && a.win.length === 1 ? WIN_NAME[a.win[0]] : '';
  const t = [w, v].filter(Boolean).join(', ');
  return t ? h('span', { class: 'tip-where' }, ` (${t})`) : null;
}

function accName(el) {
  const f = el.querySelector('input, select');
  return (el.getAttribute('aria-label') || (f && f.getAttribute('aria-label')) || el.textContent || '').trim();
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const same = (a, b) => !!b && norm(a) === norm(b);

// Below the control, centred on it; above it when it would run past the
// bottom (or under the status line); beside a wide row; always inside the
// viewport.
function place(el) {
  const r = el.getBoundingClientRect();
  if (!r.width && !r.height) return hide();
  tip.style.left = '0px';
  tip.style.top = '0px';
  const t = tip.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const sl = document.getElementById('statusline');
  const bottom = Math.min(vh, sl && sl.contains(el) ? vh : sl ? sl.getBoundingClientRect().top : vh) - EDGE;
  // A row of a list (a commit of the graph, a menu item) gets it beside
  // the row, right or else left, so walking the list with the keys never
  // hides the next rows.
  if (r.width >= ROW_W || el.closest('.menu-list')) {
    const right = r.right + GAP + t.width <= vw - EDGE, left = r.left - GAP - t.width >= EDGE;
    if (right || left) {
      tip.style.left = `${Math.round(right ? r.right + GAP : r.left - GAP - t.width)}px`;
      tip.style.top = `${Math.round(Math.max(EDGE, Math.min(r.top, bottom - t.height)))}px`;
      return;
    }
  }
  let top = r.bottom + GAP;
  if (top + t.height > bottom && r.top - GAP - t.height >= EDGE) top = r.top - GAP - t.height;
  top = Math.max(EDGE, Math.min(top, vh - EDGE - t.height));
  const left = Math.max(EDGE, Math.min(r.left + r.width / 2 - t.width / 2, vw - EDGE - t.width));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}
