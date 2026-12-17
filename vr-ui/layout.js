// Pane layout: show/hide the side panes, maximize a zone (Shift-Esc), drag
// the borders to resize. S.layout is the state; applyLayout writes it to the
// DOM (body.hide-left/right, data-max, data-win, the toggle buttons).

import { $, h } from './dom.js';
import { S, store, emit, on, NARROW, SPLIT_MIN } from './state.js';

const WIDTH = { left: [220, 700], right: [260, 1400] }; // px bounds per side panel
const MIN_CENTER = 320;
export const PANE = { tree: 'left', threads: 'right' }; // keyboard window -> side pane

// Is the side pane on screen? Not when hidden, nor while another zone is
// maximized.
export function paneShown(side) {
  const L = S.layout;
  return !L.hidden[side] && (!L.max || PANE[L.max] === side);
}

export function applyLayout() {
  const b = document.body;
  const L = S.layout;
  for (const side of ['left', 'right']) {
    b.classList.toggle('hide-' + side, !!L.hidden[side]);
    const t = $('#toggle-' + side);
    if (t) {
      t.classList.toggle('on', paneShown(side));
      t.setAttribute('aria-pressed', String(paneShown(side)));
    }
  }
  if (L.max) b.dataset.max = L.max;
  else delete b.dataset.max;
  if (L.win) b.dataset.win = L.win;
}

// On phones, the side panes stack above the diff. Start with code and
// restore the desktop layout when the viewport grows again.
export function initPanes() {
  const phone = matchMedia(NARROW);
  const restore = () => {
    S.layout.hidden.left = phone.matches || store.get('hide-left', false);
    S.layout.hidden.right = !S.draft && (phone.matches || !store.get('show-threads', false));
  };
  restore();
  applyLayout();
  phone.addEventListener('change', () => {
    reflow(restore);
    if (S.layout.hidden[PANE[S.layout.win]]) emit('set-win', 'diff');
  });
}

export function setPane(side, show) {
  const L = S.layout;
  if (L.max) {
    if (PANE[L.max] === side || !show) {
      if (PANE[L.max] === side) restoreMax();
      return;
    }
  }
  const wasMax = L.max;
  reflow(() => {
    L.max = null;
    L.hidden[side] = !show;
  });
  if (wasMax) emit('max-toggled');
}

function restoreMax() {
  setMax(null);
  emit('max-toggled');
}

// One zone fills the window (diff, threads or tree); null restores the layout.
export function setMax(win) {
  reflow(() => { S.layout.max = win || null; });
}

// A change of the panes' geometry (fn changes S.layout): applied, with
// 'layout-will-change' before and 'layout-changed' after, so a pane can
// keep what was on screen in place across the reflow (panel.js keeps the
// thread at the top of the threads pane).
function reflow(fn) {
  emit('layout-will-change');
  fn();
  applyLayout();
  applyWidths();
  emit('layout-changed');
}

// Shift-Esc: the focused zone fills the window; again restores the layout.
// The zone is the one holding keyboard focus (a reply box counts), else the
// keyboard window. The key layer follows through 'set-win' / 'max-toggled'.
export function toggleMax() {
  if (S.layout.max) {
    setMax(null);
  } else {
    const ae = document.activeElement;
    const cur = S.layout.win;
    const w = ae && ae.closest ? (ae.closest('#right') ? 'threads' : ae.closest('#left') ? 'tree' : ae.closest('#center') ? 'diff' : cur) : cur;
    if (w !== cur) emit('set-win', w);
    setMax(w);
  }
  emit('max-toggled');
}

// Space e / Space t: toggle a side pane. Showing it leaves the keyboard
// window alone (a count or verb typed next still acts where it did; Ctrl-h
// / Ctrl-l go there); hiding the pane the keys are in moves them to the
// diff. While maximized, see setPane: the maximized pane restores the
// layout; another pane restores it and shows that pane.
export function togglePane(w) {
  const side = PANE[w];
  const wasMax = S.layout.max;
  const show = !paneShown(side);
  setPane(side, show);
  // Only an explicit toggle sets a preference. Opening an inline thread
  // or writing a comment should not permanently pin the conversation pane.
  if (!matchMedia(NARROW).matches && !wasMax) {
    if (side === 'left') store.set('hide-left', !show);
    else store.set('show-threads', show);
  }
  if (!show && wasMax !== w && S.layout.win === w) emit('set-win', 'diff');
}

// --- resizers ---------------------------------------------------------------------

// Each handle is a focusable separator: drag it, or Tab to it and use the
// arrow keys (Shift: bigger steps), Home / End for the narrowest and
// widest; double-click resets.
export function initResizers() {
  const main = $('#main');
  for (const side of ['left', 'right']) {
    const r = h('div', {
      class: 'resizer', dataset: { side }, role: 'separator', tabindex: '0',
      'aria-orientation': 'vertical', 'aria-label': side === 'left' ? 'Resize the files pane' : 'Resize the threads pane',
      'aria-valuemin': String(WIDTH[side][0]), 'aria-valuemax': String(WIDTH[side][1]),
      title: 'Drag (or arrow keys) to resize · double-click resets',
    });
    r.addEventListener('pointerdown', (e) => dragResizer(e, side, r));
    r.addEventListener('keydown', (e) => resizeKey(e, side));
    r.addEventListener('dblclick', () => {
      store.del('w-' + side);
      applyWidths();
    });
    // In the Tab order where it sits: after the files pane, before the threads.
    if (side === 'left') $('#left').after(r);
    else $('#right').before(r);
  }
  applyWidths();
  // A narrower window re-clamps the stored widths (without storing the
  // clamped value, so widening again restores them). One pass per frame.
  let raf = 0;
  new ResizeObserver(() => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      applyWidths();
    });
  }).observe(main);
}

// The one width rule: within the pane's limits, leaving the diff
// MIN_CENTER beside the other pane (otherW wide). avail is #main's width.
function fitWidth(side, w, otherW, avail) {
  const [lo, hi] = WIDTH[side];
  return Math.round(Math.max(lo, Math.min(hi, avail - MIN_CENTER - otherW, w)));
}

// A pane width from a drag or a key: clamped, applied, and (save) stored.
function setWidth(side, px, save) {
  const w = clampWidth(side, px);
  $('#main').style.setProperty(`--${side}-w`, w + 'px');
  if (save) store.set('w-' + side, w);
  placeResizers();
  return w;
}

// The arrows move the border the way they point: ArrowRight widens the
// files pane and narrows the threads pane.
function resizeKey(e, side) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const cur = $('#' + side).offsetWidth;
  const step = (e.shiftKey ? 64 : 16) * (side === 'left' ? 1 : -1);
  const w = { ArrowLeft: cur - step, ArrowRight: cur + step, Home: WIDTH[side][0], End: WIDTH[side][1] }[e.key];
  if (w === undefined) return;
  e.preventDefault();
  e.stopPropagation(); // the key layer would move its cursor
  setWidth(side, w, true);
}

function clampWidth(side, px) {
  const other = side === 'left' ? $('#right') : $('#left');
  return fitWidth(side, px, other.offsetWidth || 0, $('#main').getBoundingClientRect().width);
}

// Pane widths, clamped so the diff keeps MIN_CENTER: the right pane gives
// way first, then the left. A pane without a stored width wants the CSS
// default (#main's --left-w / --right-w) and is clamped the same way; the
// clamped value is never stored, so a wider window gets the wanted width back.
function applyWidths() {
  const main = $('#main');
  const width = main.getBoundingClientRect().width;
  const stored = {}, want = {}, cur = {};
  for (const side of ['left', 'right']) {
    stored[side] = store.get('w-' + side, null);
    main.style.removeProperty(`--${side}-w`);
  }
  const css = getComputedStyle(main);
  for (const side of ['left', 'right']) {
    want[side] = stored[side] || parseFloat(css.getPropertyValue(`--${side}-w`)) || WIDTH[side][0];
    cur[side] = $('#' + side).offsetWidth > 0 ? want[side] : 0;
  }
  const fit = (side, w, other) => fitWidth(side, w, other, width);
  if (cur.right) cur.right = fit('right', want.right, cur.left);
  if (cur.left) cur.left = fit('left', want.left, cur.right);
  for (const side of ['left', 'right']) {
    // A hidden pane keeps its stored width, fitted as if alone, for when it shows.
    const w = cur[side] || (stored[side] ? fit(side, want[side], 0) : want[side]);
    if (stored[side] || w !== want[side]) main.style.setProperty(`--${side}-w`, w + 'px');
  }
  placeResizers();
}

// Handles sit on the borders of the side panels; hidden with the panel.
function placeResizers() {
  const main = $('#main');
  const mr = main.getBoundingClientRect();
  for (const r of main.querySelectorAll('.resizer')) {
    const pane = r.dataset.side === 'left' ? $('#left') : $('#right');
    const shown = pane.offsetWidth > 0 && $('#center').offsetWidth > 0;
    r.hidden = !shown;
    if (!shown) continue;
    const pr = pane.getBoundingClientRect();
    r.style.left = (r.dataset.side === 'left' ? pr.right : pr.left) - mr.left + 'px';
    r.setAttribute('aria-valuenow', String(Math.round(pr.width)));
  }
}

function dragResizer(e, side, r) {
  if (e.button !== 0) return;
  e.preventDefault();
  r.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  const main = $('#main');
  let w = null;
  const move = (ev) => {
    const mr = main.getBoundingClientRect();
    w = setWidth(side, side === 'left' ? ev.clientX - mr.left : mr.right - ev.clientX, false);
  };
  const up = () => {
    r.removeEventListener('pointermove', move);
    r.removeEventListener('pointerup', up);
    r.removeEventListener('pointercancel', up);
    document.body.classList.remove('resizing');
    if (w) store.set('w-' + side, w);
  };
  r.addEventListener('pointermove', move);
  r.addEventListener('pointerup', up);
  r.addEventListener('pointercancel', up);
}

// body.narrow follows the 900px breakpoint; a change of it, or of the diff
// pane crossing SPLIT_MIN, emits 'narrow' (the diff style follows:
// controls.applyStyle). At phone width the columns stack
// and the file tree folds from its header; it starts folded when the diff
// has more than 8 files.
export function initNarrow() {
  const mq = window.matchMedia(NARROW);
  const narrow = () => document.body.classList.toggle('narrow', mq.matches);
  mq.addEventListener('change', () => {
    narrow();
    emit('narrow', mq.matches);
  });
  narrow();
  // The diff pane's own width (panes shown, hidden, resized): below
  // SPLIT_MIN split gives way to unified. A hidden pane (0 wide) changes
  // nothing.
  new ResizeObserver(() => {
    const w = $('#center').clientWidth;
    if (!w) return;
    const n = w < SPLIT_MIN;
    if (n === !!S.centerNarrow) return;
    S.centerNarrow = n;
    emit('narrow', mq.matches);
  }).observe($('#center'));
  const btn = $('#tree-toggle');
  btn.addEventListener('click', () => setTreeShut(!document.body.classList.contains('tree-shut')));
  let decided = false;
  on('files', () => {
    if (decided) return;
    decided = true;
    setTreeShut(S.files.length > 8);
  });
  on('reset', () => { decided = false; });
}

function setTreeShut(shut) {
  document.body.classList.toggle('tree-shut', shut);
  $('#tree-toggle').setAttribute('aria-expanded', String(!shut));
}

// --- the commit graph / file tree split (the left pane) ----------------------------

// The graph section (#graph-box) is as tall as its rows, up to a cap:
// 44% of the pane by default, or the height the split handle (#graph-split)
// was dragged to (stored per browser). Arrow keys move it (Shift: bigger
// steps), double-click resets. The section scrolls on its own beyond it.
const GRAPH_MIN = 64;
export function initGraphSplit() {
  const box = $('#graph-box'), split = $('#graph-split');
  if (!box || !split) return;
  const set = (px, save) => {
    const max = Math.max(GRAPH_MIN, window.innerHeight - 200);
    const v = Math.round(Math.max(GRAPH_MIN, Math.min(max, px)));
    box.style.maxHeight = v + 'px';
    split.setAttribute('aria-valuenow', String(v));
    if (save) store.set('graph-h', v);
  };
  const stored = store.get('graph-h', null);
  if (typeof stored === 'number') set(stored, false);
  split.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing-v');
    const top = box.getBoundingClientRect().top;
    let last = null;
    const move = (ev) => { last = ev.clientY - top; set(last, false); };
    const up = () => {
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', up);
      split.removeEventListener('pointercancel', up);
      document.body.classList.remove('resizing-v');
      if (last != null) set(last, true);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up);
    split.addEventListener('pointercancel', up);
  });
  split.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = e.shiftKey ? 64 : 16;
    const cur = box.getBoundingClientRect().height;
    const v = { ArrowUp: cur - step, ArrowDown: cur + step }[e.key];
    if (v === undefined) return;
    e.preventDefault();
    e.stopPropagation(); // the key layer would move its cursor
    set(v, true);
  });
  split.addEventListener('dblclick', () => {
    store.del('graph-h');
    box.style.maxHeight = '';
    split.removeAttribute('aria-valuenow');
  });
}
