// Transient messages, bottom centre. kind: '' | 'ok' | 'err'. action:
// {label, fn} adds one inline button (e.g. Reopen after a resolve); clicking
// it runs fn and dismisses the toast. key names what a toast is about (a
// thread id, 'filter'); it defaults to the message, so a repeat never
// stacks: a toast with the key of one on screen takes its place, updated in
// place with a fresh timer (and a stale Reopen never outlives its state).
// At most MAX show. Past that the oldest plain (ok / info) toast goes
// first, the new one included, then the oldest error, and an undo last:
// chatter never pushes out an error or an undo. The timer pauses while the pointer
// or focus is on a toast. #toasts is a polite live region; errors are
// alerts.

import { $, h } from './dom.js';

const MAX = 3;

// life: how long it shows, in ms (default: 8 s with an action, 6 s for
// an error, else 4.5 s).
export function toast(msg, kind, action, { key, life } = {}) {
  const box = $('#toasts');
  key = key || `${kind || ''}:${msg}`;
  const old = [...box.querySelectorAll('.toast')].find((x) => x.dataset.key === key);
  const t = old || h('div', { dataset: { key } });
  t.className = 'toast ' + (kind || '');
  if (kind === 'err') t.setAttribute('role', 'alert');
  else t.removeAttribute('role');
  t.replaceChildren(h('span', null, msg));
  if (action) {
    t.appendChild(h('button', {
      class: 'toast-act',
      onclick: () => { dismiss(t); action.fn(); },
    }, action.label));
  }
  if (!old) {
    box.appendChild(t);
    t.addEventListener('pointerenter', () => pause(t, true));
    t.addEventListener('pointerleave', () => pause(t, t.contains(document.activeElement)));
    t.addEventListener('focusin', () => pause(t, true));
    t.addEventListener('focusout', (e) => pause(t, t.matches(':hover') || t.contains(e.relatedTarget)));
  }
  const rank = (x) => (x.querySelector('.toast-act') ? 2 : x.classList.contains('err') ? 1 : 0);
  while (box.children.length > MAX) dismiss([...box.children].reduce((a, x) => (rank(x) < rank(a) ? x : a)));
  if (!t.isConnected) return; // chatter that lost its place
  t.life = life || (action ? 8000 : kind === 'err' ? 6000 : 4500);
  t.paused = false;
  arm(t);
}

// The timer: fade after t.life ms, then go; paused, it waits and restarts
// in full on resume (the reader got interrupted, not done).
function arm(t) {
  clearTimeout(t.timer);
  t.classList.remove('out');
  if (t.paused) return;
  t.timer = setTimeout(() => {
    t.classList.add('out');
    t.timer = setTimeout(() => t.remove(), 500);
  }, t.life);
}

function pause(t, on) {
  if (t.paused === on) return;
  t.paused = on;
  arm(t);
}

function dismiss(t) {
  clearTimeout(t.timer);
  t.remove();
}

// The one wording for a failed action: '<what>: <reason>' (e.g. 'Could not
// send to Claude: the Deck server is not reachable').
export function toastError(what, e, opts) {
  toast(`${what}: ${(e && e.message) || e}`, 'err', null, opts);
}

// Whether a toast with this key is on screen and not fading out.
export function toastShown(key) {
  return [...$('#toasts').querySelectorAll('.toast')].some((x) => x.dataset.key === key && !x.classList.contains('out'));
}
