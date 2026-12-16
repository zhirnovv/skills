// Dropdown built on <details>, closed on selection, an outside click or Esc.
// Opened from the keyboard, focus goes to its first item; j/k and the
// arrows move through the items (keys/dispatch.js menuKeys).
// items: [text, fn, tip?, key?, attrs?]; tip is the item's tooltip line
// (tooltip.js), key sets data-key so a caller can hide one item later,
// attrs go on the item's button (a data-action: the key binding it shares). Menus are built once and updated in place
// (setMenuDisabled), so a live update never closes an open menu.

import { h } from './dom.js';

// cls: an extra .btn variant for the summary (e.g. 'claude').
export function menu(label, items, { disabled = false, cls = '' } = {}) {
  const d = h('details', { class: 'menu' });
  const sum = h('summary', { class: 'btn sm' + (cls ? ' ' + cls : '') }, label, h('span', { class: 'chev caret' }));
  const list = h('div', { class: 'menu-list' });
  for (const it of items) {
    if (!it) continue;
    const [text, fn, tip, key, attrs] = it;
    list.appendChild(h('button', { ...attrs, dataset: { ...(key ? { key } : null), ...(tip ? { tip } : null) }, onclick: () => { d.open = false; fn(); } }, text));
  }
  d.append(sum, list);
  setMenuDisabled(d, !!disabled);
  return d;
}

// A disabled menu (any details.menu: built here, or index.html's commit
// picker) does not open: initMenus stops its summary's click (Enter and
// Space on a summary arrive as one).
export function setMenuDisabled(d, on) {
  d.classList.toggle('disabled', on);
  d.querySelector(':scope > summary').setAttribute('aria-disabled', String(on));
  if (on && d.open) d.open = false;
}

// Called once from main(): a click outside an open menu closes it, and so
// does Esc. Esc is caught on the way down (capture), so the key layer never
// also sees it (its escape() would go on to the draft or the thread);
// Shift-Esc stays the maximize key.
export function initMenus() {
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    const open = document.querySelectorAll('details.menu[open]');
    if (!open.length) return;
    for (const d of open) {
      d.open = false;
      if (d.contains(document.activeElement)) document.activeElement.blur();
    }
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // An opening menu stays inside the viewport ('toggle' does not bubble:
  // caught on the way down). One opened from the keyboard (its summary
  // still has focus: a mouse click gives focus back, keys/index.js) moves
  // focus into its list, where dispatch.menuKeys walks it. A closing menu
  // lets go of focus left inside its list, so the next key (Space: the
  // leader) never presses a hidden item.
  document.addEventListener('toggle', (e) => {
    const d = e.target;
    if (!d.matches || !d.matches('details.menu')) return;
    const ae = document.activeElement;
    if (d.open) {
      fitMenu(d);
      if (ae && ae.parentElement === d && ae.tagName === 'SUMMARY') focusItem(d);
    } else if (ae && d.contains(ae) && ae.tagName !== 'SUMMARY') {
      ae.blur();
    }
  }, true);
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('details.menu.disabled > summary')) e.preventDefault();
  }, true);
  document.addEventListener('click', (e) => {
    for (const d of document.querySelectorAll('details.menu[open]')) {
      // The path, not e.target: a click may rebuild the list it hit (the
      // commit picker), leaving the target detached.
      if (!e.composedPath().includes(d)) d.open = false;
    }
  });
}

// The items the keys can reach: neither disabled nor hidden.
export function menuItems(list) {
  return [...list.querySelectorAll('button')].filter((b) => !b.disabled && !b.hidden);
}

// Focus the menu's selected item (.on, the commit picker's), else its first.
function focusItem(d) {
  const list = d.querySelector(':scope > .menu-list');
  const items = list ? menuItems(list) : [];
  const b = items.find((x) => x.classList.contains('on')) || items[0];
  if (b) b.focus({ preventScroll: true });
}

// A list hangs from its summary's left edge (style.css); one that would run
// past the right edge of the viewport moves left, never past its left edge.
// One that would run under the bars covering the bottom (the status line,
// the threads footer) or off the viewport opens upward (.up) when it fits
// there, so every item, the focused one included, is on screen.
const EDGE = 8;
const BOTTOM_BARS = '#statusline, .pfoot';
function fitMenu(d) {
  const list = d.querySelector(':scope > .menu-list');
  if (!list) return;
  list.style.left = '';
  list.classList.remove('up');
  const r = list.getBoundingClientRect();
  const over = r.right - (document.documentElement.clientWidth - EDGE);
  if (over > 0) list.style.left = `${-Math.max(0, Math.min(over, r.left - EDGE))}px`;
  let bottom = document.documentElement.clientHeight - EDGE;
  for (const bar of document.querySelectorAll(BOTTOM_BARS)) {
    const b = bar.getBoundingClientRect();
    if (b.height && b.left < r.right && b.right > r.left && b.top > r.top) bottom = Math.min(bottom, b.top - EDGE);
  }
  const top = d.getBoundingClientRect().top;
  if (r.bottom > bottom && top - EDGE - r.height >= EDGE) list.classList.add('up');
}
