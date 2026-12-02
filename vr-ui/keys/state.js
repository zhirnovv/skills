// The key layer's own mutable state, shared by the keys/ modules. The
// keyboard window itself is S.layout.win (L here).

import { S } from '../state.js';

export const L = S.layout;

export const K = {
  visual: false,
  c: null, // diff cursor: {key, kind, path, dir, side, line}
  vis: null, // visual anchor (same shape)
  treeKey: null, // tree cursor: the row's data-k ('d:dir' / 'f:path')
  treeIdx: 0,
  thread: null, // thread the keys act on in the diff: picked by n/N, the list or openThread
  pending: [], // tokens of a sequence in progress
  count: '',
  escArmed: 0,
  help: false,
};

export const WIN_ORDER = ['tree', 'diff', 'threads'];
export const WIN_NAME = { tree: 'files', diff: 'diff', threads: 'threads' };
// Each window's zone of the page: a click or focus there enters it.
export const WIN_ZONE = { tree: '#left', diff: '#center', threads: '#right' };

// The window whose zone holds el, or null (the header, the status line).
export function winOf(el) {
  if (!el || !el.closest) return null;
  return WIN_ORDER.find((w) => el.closest(WIN_ZONE[w])) || null;
}
