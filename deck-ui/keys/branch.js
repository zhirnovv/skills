// The cursor of the branch page: one list, from the overview's items down to
// the last commit. The cursor is the focus, so Tab, a screen reader and these
// keys agree on where you are.

import { $, clamp, commitRows } from '../dom.js';
import { S, on, emit } from '../state.js';
import { K } from './state.js';

let last = ''; // the item to come back to

const box = () => $('#graph-box');
const nameOf = (el) => el.dataset.focusKey || el.dataset.sha || el.id;
const shown = (el) => el.offsetParent !== null;

function stops() {
  return [...$('#overview').querySelectorAll('[data-focus-key]'), $('#history-branch'), ...commitRows()].filter(shown);
}

// The item that has the focus, or holds it (a fold's own button).
function current(list) {
  const a = document.activeElement;
  if (!a || !$('#history').contains(a)) return -1;
  const i = list.indexOf(a);
  return i >= 0 ? i : list.indexOf(a.closest('.ov-row, .ov-cards > li, .gentry')?.querySelector('[data-focus-key], button.gnode'));
}

function go(el, first) {
  el.focus({ preventScroll: true });
  if (first) box().scrollTop = 0; // the title too
  else el.scrollIntoView({ block: 'nearest' });
}

// Where the first key lands: the item you left, the picked commit, the top.
function entry(list) {
  return list.find((el) => nameOf(el) === last) || (S.mode === 'commits' && list.find((el) => el.matches('.gnode.on'))) || list[0];
}

function move(fn) {
  const list = stops();
  if (!list.length) return;
  const i = current(list);
  const to = i < 0 ? list.indexOf(entry(list)) : clamp(fn(list, i), 0, list.length - 1);
  go(list[to], to === 0);
}

export const branchDown = (n) => move((list, i) => i + n);

export function branchEdge(end, count, had) {
  const list = stops();
  if (!list.length) return;
  const i = had ? clamp(count - 1, 0, list.length - 1) : end ? list.length - 1 : 0;
  go(list[i], i === 0);
}

// The top of the branch page, from any level. An open thread list lets go of the keys.
export function branchTop() {
  if (!S.commits) emit('level', 'commits');
  K.visual = false;
  S.layout.win = 'diff';
  branchEdge(false, 1, false);
}

export function branchHalf(dir, n) {
  const y = (el) => el.getBoundingClientRect().top;
  const was = document.activeElement, from = y(was);
  move((list, i) => {
    const goal = y(list[i]) + dir * n * box().clientHeight / 2;
    if (dir > 0) {
      const j = list.findIndex((el, k) => k > i && y(el) >= goal);
      return j < 0 ? list.length - 1 : j;
    }
    return Math.max(0, list.findLastIndex((el, k) => k < i && y(el) <= goal));
  });
  // The page moves with the cursor, so it keeps its place on the screen.
  const now = document.activeElement;
  if ($('#history').contains(was) && now !== stops()[0]) box().scrollTop += y(now) - from;
}

// } and {: the overview's parts, then the timeline.
export function branchPart(dir, n) {
  const part = (el) => el.closest('#overview section') || $('#commits-list');
  move((list, i) => {
    for (; n > 0; n--) {
      if (dir > 0) {
        const j = list.findIndex((el, k) => k > i && part(el) !== part(list[i]));
        if (j < 0) return i;
        i = j;
      } else {
        const start = list.findIndex((el) => part(el) === part(list[i]));
        i = i > start ? start : list.findIndex((el) => part(el) === part(list[Math.max(0, start - 1)]));
      }
    }
    return i;
  });
}

// how: open (l), close (h) or toggle (za) what an item under Added relies on.
// l on an open or plain item goes on: into the list, or into the code.
export function branchFold(how) {
  const list = stops();
  const i = current(list);
  if (i < 0) return move((_, x) => x);
  const li = list[i].closest('.ov-added li');
  const fold = li && li.querySelector(':scope > .ov-row > button');
  const open = fold && fold.getAttribute('aria-expanded') === 'true';
  if (fold && (how === 'toggle' || open === (how === 'close'))) return fold.click();
  if (how === 'open') return open ? go(list[i + 1]) : list[i].click();
  const up = how === 'close' && li && li.parentElement.closest('.ov-added li');
  if (up) go(up.querySelector('[data-focus-key]'));
  else if (how === 'close') emit('back');
}

export function branchEnter() {
  const list = stops();
  const i = current(list);
  if (i < 0) return move((_, x) => x);
  list[i].click();
}

// What the status line calls the item.
export function branchAt() {
  const list = stops();
  const el = list[current(list)];
  return !el ? '' : el.dataset.sha ? (el.dataset.sha === 'worktree' ? 'uncommitted' : el.dataset.sha.slice(0, 7)) : (el.dataset.focusKey || 'All changes').split('\n').pop();
}

export function initBranch() {
  $('#history').addEventListener('focusin', () => {
    const list = stops(), el = list[current(list)];
    if (el) last = nameOf(el);
  });
  // Back on the page: the same item has the keys, unless they are in use.
  on('surface', () => {
    if (!S.commits || !last || S.layout.win === 'threads' || K.help) return;
    const a = document.activeElement;
    if (a !== document.body && shown(a)) return;
    stops().find((el) => nameOf(el) === last)?.focus({ preventScroll: true });
  });
  on('reset', () => { last = ''; });
}
