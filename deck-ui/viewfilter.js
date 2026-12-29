// Which files the diff and the file tree show (the view filter: Inbox or
// All) and the rules files.js and tree.js apply to it. Pure: no imports,
// no DOM; node tests in tests/viewfilter.test.mjs.
//
// A file is in the inbox when it still asks for the reviewer: its changes
// here are new to them (unread), partly read, changed since they viewed
// them, or it has an open thread. A file's state is
// review.fileState(...).state: none | unread | partly | changed | viewed;
// 'none' (deck can't identify the change, so it can't be marked) is in the
// inbox only for an open thread: it could never leave it otherwise. In a
// stacked branch's Worktree or HEAD view a file is 'viewed' when every
// piece of it was seen in its commits, so the rule needs nothing per view.

export const FILTERS = ['inbox', 'all'];
export const LABEL = { inbox: 'Inbox', all: 'All' };
export const TITLE = {
  inbox: 'Files that still need you: new, changed since viewed, or with an open thread',
  all: 'Every file of this view',
};

// A stored value that is not a filter reads as 'inbox'.
export const validFilter = (v) => (FILTERS.includes(v) ? v : 'inbox');

export const otherFilter = (v) => (validFilter(v) === 'inbox' ? 'all' : 'inbox');

// open: the file's open threads (shown or ghost).
export function inInbox(state, open = 0) {
  return state === 'unread' || state === 'partly' || state === 'changed' || open > 0;
}

// Every file of the view is out of the inbox (and there is a file): the
// view shows them all, collapsed, under the 'Inbox clear' note.
export const inboxClear = (files) => files.length > 0 && !files.some((f) => f.inbox);

// The filter wants f hidden: Inbox, f out of the inbox, and not revealed
// (a thread opened on it, a jump to it). clear: the view's inbox is empty
// (inboxClear), when nothing hides.
export function wantsHidden(filter, f, clear = false) {
  return validFilter(filter) === 'inbox' && !clear && !f.inbox && !f.revealed;
}

const files = (n) => `${n} file${n === 1 ? '' : 's'}`;

// The Files header's note on what the filter hides ('' when nothing).
export const hiddenNote = (n) => (n ? `${n} viewed hidden` : '');

// The note over a view whose inbox is empty: total files, all viewed (or
// unmarkable).
export const clearNote = (n) => `Inbox clear · ${files(n)} viewed`;

// Where a cursor goes when its row hides: keep[i] says whether old row i
// stays. The first kept row at or after i, else the last kept before it,
// else -1.
export function fallbackIndex(keep, i) {
  for (let j = Math.max(i, 0); j < keep.length; j++) if (keep[j]) return j;
  for (let j = Math.min(i, keep.length) - 1; j >= 0; j--) if (keep[j]) return j;
  return -1;
}

// Why the tree's Collapse all (close) / Expand all can't act, or '' when
// it can. shut: the fold state of each tree folder that shows files.
export function foldWhy(close, { query = '', loaded = true, shut = [] } = {}) {
  if (!loaded) return 'No diff loaded';
  if (query) return 'Folders stay open while the filter is set';
  if (!shut.length) return 'No folders shown';
  if (close && shut.every(Boolean)) return 'Every folder is already collapsed';
  if (!close && !shut.some(Boolean)) return 'Every folder is already expanded';
  return '';
}

// The Files header's count: shown of total, or the total alone when
// nothing is hidden (by the text filter or the view filter).
export function totalText(shown, total) {
  return shown < total ? `${shown} of ${files(total)}` : files(total);
}
