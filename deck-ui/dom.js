// DOM helpers with no app state.

export const $ = (sel) => document.querySelector(sel);
export const $$ = (sel, root) => [...(root || document).querySelectorAll(sel)];

// Outline symbols in index.html share the toolbar's text colour.
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'glyph');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

// Height of one diff row in px: --diffs-line-height in style.css.
export const LINE_H = 24;

export function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    e.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
  }
  return e;
}

// replaceChildren() would render null/false as text; skip them.
export function put(el, ...kids) {
  el.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
}

// .dir uses direction:rtl so the ellipsis eats the start of the path; LRM
// marks keep the trailing "/" where it belongs.
export function ltr(s) {
  return s ? '‎' + s + '‎' : '';
}

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// A text box: keys typed there are text, not commands. Checkboxes, buttons
// and <select>s are not (the key layer handles a focused <select> itself,
// and leaves Space / Enter to a focused checkbox: isToggle).
const TEXT_INPUTS = new Set(['', 'text', 'search', 'email', 'url', 'number', 'password']);
export const editable = (t) => !!t && (t.tagName === 'TEXTAREA' || !!t.isContentEditable || (t.tagName === 'INPUT' && TEXT_INPUTS.has((t.getAttribute('type') || '').toLowerCase())));

// A checkbox or radio: Space toggles it natively (Enter too, in deck).
export const isToggle = (t) => !!t && t.tagName === 'INPUT' && ['checkbox', 'radio'].includes((t.getAttribute('type') || '').toLowerCase());

// The Retry button every failed load offers.
export function retryBtn(fn, cls = 'btn sm') {
  return h('button', { class: cls, onclick: fn }, 'Retry');
}

export function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// Rebuilding or moving elements blurs what is focused inside them (a
// reply box, a commit, a Viewed checkbox); the next keystrokes would then
// hit the key commands. keepFocus(fn) runs fn and, when focus fell to the
// page, gives it back with a text box's selection: to the same element
// when it is still in the page, else to the one rebuilt in its place,
// found by the same stable key (data-sha, data-tid, data-k or
// data-focus-key) and tag.
const FOCUS_KEYS = [['sha', 'data-sha'], ['tid', 'data-tid'], ['k', 'data-k'], ['focusKey', 'data-focus-key']];
export function keepFocus(fn) {
  const a = document.activeElement;
  if (!a || a === document.body) return fn();
  const sel = typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd, a.selectionDirection] : null;
  const key = FOCUS_KEYS.find(([k]) => a.dataset && a.dataset[k] != null);
  const restore = () => {
    const now = document.activeElement;
    if (now && now !== document.body) return true; // not blurred, or focus moved on purpose
    const el = a.isConnected ? a
      : key && [...document.querySelectorAll(`[${key[1]}="${CSS.escape(a.dataset[key[0]])}"]`)].find((x) => x.tagName === a.tagName);
    if (!el) return false;
    el.focus({ preventScroll: true });
    if (sel && el.value === a.value) {
      try {
        el.setSelectionRange(...sel);
      } catch {
        /* ignore */
      }
    }
    return true;
  };
  try {
    return fn();
  } finally {
    if (!restore()) requestAnimationFrame(restore);
  }
}

// Clipboard write with a fallback for insecure contexts. Resolves to true
// when the text was copied.
export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
  }
  return Promise.resolve(legacyCopy(text));
}

function legacyCopy(text) {
  const focus = document.activeElement;
  const ta = h('textarea', { style: 'position:fixed;top:-100px;opacity:0' });
  ta.value = text;
  (document.querySelector('dialog[open]') || document.body).appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  // Keep reader shortcuts working after the temporary textarea takes focus.
  if (focus?.isConnected) focus.focus({preventScroll:true});
  return ok;
}

// Vertical-only scrollIntoView inside one scrolling pane. The native call
// also scrolls every scrollable ancestor (in a diff: the horizontally
// overflowing <code> box, which cuts off the first characters of every line).
// block: 'center', 'start' or 'nearest'. inset.top/bottom keep the element
// clear of sticky bars; margin is extra room left past the edge when scrolling.
export function scrollIntoPaneY(pane, el, block, behavior, { top: insetTop = 0, bottom: insetBottom = 0, margin = 0 } = {}) {
  const v = paneView(pane), r = el.getBoundingClientRect();
  const top = v.top + insetTop, bot = v.bottom - insetBottom;
  let d = 0;
  if (block === 'center') d = (r.top + r.height / 2) - (top + (bot - top) / 2);
  else if (block === 'start') d = r.top - top - margin;
  else if (r.top < top) d = r.top - top - margin;
  else if (r.bottom > bot) d = Math.min(r.bottom - bot + margin, r.top - top);
  if (d) v.el.scrollBy({ top: d, behavior: behavior || 'auto' });
}

// What scrolls a pane, and the part of the window it is seen through: the
// pane itself (side by side), or the page when the pane does not scroll
// (the stacked layout below 900px: the panes grow and the page scrolls,
// seen down to the fixed status line). Every scroll of a pane measures
// through this.
export function paneView(pane) {
  const oy = getComputedStyle(pane).overflowY;
  if (oy === 'auto' || oy === 'scroll') {
    const r = pane.getBoundingClientRect();
    return { el: pane, top: r.top, bottom: r.bottom, left: r.left, width: r.width, height: pane.clientHeight };
  }
  // (seen below the header and the commit bar's nav row, sticky there,
  // and above the status line)
  const sl = document.getElementById('statusline'), bar = document.getElementById('top'), nav = document.getElementById('cb-nav');
  const bottom = sl ? sl.getBoundingClientRect().top : window.innerHeight;
  let top = bar ? Math.max(0, bar.getBoundingClientRect().bottom) : 0;
  if (nav && getComputedStyle(nav).position === 'sticky') top = Math.max(top, nav.getBoundingClientRect().bottom);
  const r = pane.getBoundingClientRect();
  return { el: document.scrollingElement || document.documentElement, top, bottom, left: r.left, width: r.width, height: bottom - top };
}

// Ctrl/Cmd+Enter submits (plain Enter is a newline: Markdown fences need
// it); Esc calls escape (vim-like: leave insert mode).
export function bindTextarea(ta, { submit, escape }) {
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape' && !e.shiftKey) {
      e.preventDefault();
      escape();
    }
  });
}

// The commits of the Timeline that are shown.
export const commitRows = () => [...$('#commits-list').querySelectorAll('button.gnode:not([hidden])')];

// The detail line of a control's tooltip (tooltip.js shows it, and follows a
// change while it is up). '' or null drops it.
export function setTip(el, text) {
  if (!el) return el;
  if (text) el.dataset.tip = text;
  else delete el.dataset.tip;
  return el;
}
export const tipText = (el) => (el && el.dataset.tip) || '';
