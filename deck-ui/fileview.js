// One file at a time: the Diff / Outline / Source tabs over the focused file
// (S.focus). Diff is the real diff view (files.js), so comments and Viewed
// marks work there. Outline and Source read the whole file, and are all an
// unchanged file has. The tab picked stays from file to file.

import { $, h, put, clamp, paneView } from './dom.js';
import { S, on, emit } from './state.js';
import { get } from './api.js';
import { toast } from './toast.js';
import { outline } from './structure-model.js';

const PAGE = 500;
let picked = 'Diff', forced = '', line = 1, now = '';

export const fileTabs = h('div', { id: 'file-tabs', class: 'seg', role: 'group', 'aria-label': 'Show the file as', 'data-action': 'file.tab file.tabPrev' });

// The focused path, or '' for a folder or everything.
export const oneFile = () => (S.surface === 'code' && !S.focus.endsWith('/') ? S.focus : '');

const changed = (path) => S.byPath.get(path)?.meta.path === path;

// once: for this file only (a link to a line); the tab picked stays.
export function showTab(name, at = 1, once = false) {
  forced = once ? name : '';
  if (!once) picked = name;
  line = at;
  now = '';
  render();
}

const tabs = () => [...fileTabs.children];

// gt / gT: the tab dir further, around the end.
export function stepTab(dir) {
  const all = tabs();
  if (!oneFile() || all.length < 2) return toast('Open one file to switch between its diff, outline and source.');
  const i = all.findIndex((b) => b.getAttribute('aria-pressed') === 'true');
  all[(i + (dir % all.length) + all.length) % all.length].click();
}

let count = 0; // the lines of the file shown

// Outline and Source by key. Source has no cursor: it scrolls, and line n is
// marked. fn(list, i): the symbol to go to; for Source, y: how far to scroll.
export function fileMove(fn, y) {
  const list = [...$('#file-view').querySelectorAll('.fv-symbol')];
  if (S.tab !== 'Outline' || !list.length) return paneView($('#center')).el.scrollBy({ top: y });
  const i = list.indexOf(document.activeElement);
  const to = list[i < 0 && y < Infinity ? 0 : clamp(fn(list, i), 0, list.length - 1)];
  to.focus({ preventScroll: true });
  to.scrollIntoView({ block: 'nearest' });
}

export function fileLine(n) {
  if (S.tab === 'Outline') return fileMove(() => (n === Infinity ? 1e9 : n - 1), Infinity);
  line = clamp(n, 1, Math.max(1, count));
  render();
  if (line === 1) $('#center').scrollTop = 0;
}

const link = (label, fn, cls = 'btn sm ghost', ...kids) => h('button', { class: cls, type: 'button', 'aria-label': label, onclick: fn }, ...(kids.length ? kids : [label]));

function render() {
  const path = oneFile();
  const loading = !S.diff || S.diff.structure;
  const diff = !path || loading || changed(path);
  const tab = !path || loading ? 'Diff' : diff ? forced || picked : (forced || picked) === 'Diff' ? 'Source' : forced || picked;
  S.tab = tab === 'Diff' ? '' : tab;
  document.body.classList.toggle('one-file', !!path);
  document.body.classList.toggle('no-diff', !!S.tab);
  fileTabs.hidden = !path;
  put(fileTabs, ...[diff && 'Diff', 'Outline', 'Source'].filter(Boolean).map((x) =>
    h('button', { type: 'button', 'aria-pressed': String(x === tab), onclick: () => { showTab(x); $('#center').scrollTop = 0; emit('file-tab'); } }, x)));
  $('#file-view').hidden = !S.tab;
  if (!S.tab) {
    now = '';
    return put($('#file-view'));
  }
  const key = [S.wt, S.diff.target, path, tab, line].join('\n');
  if (key !== now) load(path, tab, key);
}

async function load(path, tab, key) {
  const box = $('#file-view');
  const same = now && now.split('\n')[2] === path; // newer code: the old text stays until it comes
  now = key;
  if (!same) put(box, 'Loading…');
  const old = S.byPath.get(path)?.meta.status === 'deleted';
  try {
    const { text = '', reason } = await get('/api/file', { wt: S.wt, rev: old ? S.diff.base : S.diff.target, path, preview: 1 }, { latest: 'file-view' });
    if (now !== key) return;
    if (reason) return put(box, reason);
    const lines = text.split('\n');
    if (!lines.at(-1)) lines.pop();
    count = lines.length;
    if (!count) return put(box, 'Empty file');
    if (tab === 'Outline') showOutline(box, outline(path, lines));
    else showSource(box, lines, line);
  } catch (e) {
    if (e.quiet || now !== key) return;
    now = '';
    put(box, e.status === 404 ? 'This file is not in this version.' : e.message, ' ', link('Retry', render));
  }
}

function showOutline(box, symbols, start = 0) {
  if (!symbols.length) return put(box, 'No outline for this file.');
  const end = start + PAGE;
  put(box, start > 0 && link('Earlier symbols', () => showOutline(box, symbols, start - PAGE)),
    symbols.slice(start, end).map((s) => link('Go to line ' + s.line, () => showTab('Source', s.line),
      'fv-symbol', h('span', null, String(s.line)), h('code', null, s.text))),
    end < symbols.length && link('More symbols', () => showOutline(box, symbols, end)));
}

function showSource(box, lines, target) {
  const start = Math.max(0, target - 101), end = start + PAGE;
  const pre = h('pre', { class: 'fv-source' }, lines.slice(start, end).map((text, i) =>
    h('span', { class: start + i + 1 === target && target > 1 ? 'here' : '' }, h('i', null, String(start + i + 1)), text || ' ')));
  put(box, start > 0 && link('Earlier lines', () => showTab('Source', Math.max(1, start - 298))),
    pre, lines.length > end && link('More lines', () => showTab('Source', end + 1)));
  if (target > 1) pre.children[target - 1 - start].scrollIntoView({ block: 'center' });
}

on('focus', () => { line = 1; forced = ''; render(); });
on('files', render);
on('surface', render);
on('reset', () => { now = ''; line = 1; });
// Code to show (a thread, a draft): only the diff has it.
on('show-diff', () => { if (S.tab) showTab('Diff', 1, true); });
