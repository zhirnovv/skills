// node --test deck-ui/tests: the view filter's rules (viewfilter.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FILTERS, LABEL, TITLE, validFilter, otherFilter, inInbox, inboxClear, wantsHidden,
  hiddenNote, clearNote, fallbackIndex, foldWhy, totalText,
} from '../viewfilter.js';

test('two filters, Inbox first, each labelled', () => {
  assert.deepEqual(FILTERS, ['inbox', 'all']);
  for (const f of FILTERS) {
    assert.ok(LABEL[f], f);
    assert.ok(TITLE[f], f);
  }
});

test('validFilter: anything else (an older deck\'s filters too) reads as inbox', () => {
  assert.equal(validFilter('all'), 'all');
  assert.equal(validFilter('inbox'), 'inbox');
  for (const bad of [undefined, null, '', 'unviewed', 'changed', 'viewed', 3, {}]) assert.equal(validFilter(bad), 'inbox');
  assert.equal(otherFilter('inbox'), 'all');
  assert.equal(otherFilter('all'), 'inbox');
  assert.equal(otherFilter('bogus'), 'all');
});

test('inInbox: new, partly, changed, or an open thread', () => {
  const states = ['none', 'unread', 'partly', 'changed', 'viewed'];
  assert.deepEqual(states.map((s) => inInbox(s)), [false, true, true, true, false]);
  assert.deepEqual(states.map((s) => inInbox(s, 1)), [true, true, true, true, true]);
  assert.equal(inInbox(undefined), false);
});

test('inboxClear: files, and none in the inbox', () => {
  assert.equal(inboxClear([]), false);
  assert.equal(inboxClear([{ inbox: false }, { inbox: false }]), true);
  assert.equal(inboxClear([{ inbox: false }, { inbox: true }]), false);
});

test('wantsHidden: Inbox hides what left it, unless revealed or the inbox is clear', () => {
  const f = (inbox, revealed = false) => ({ inbox, revealed });
  assert.equal(wantsHidden('inbox', f(false)), true);
  assert.equal(wantsHidden('inbox', f(true)), false);
  assert.equal(wantsHidden('inbox', f(false, true)), false);
  assert.equal(wantsHidden('inbox', f(false), true), false); // clear: every file shows
  assert.equal(wantsHidden('all', f(false)), false);
  assert.equal(wantsHidden('bogus', f(false)), true); // reads as inbox
});

test('hiddenNote and clearNote', () => {
  assert.equal(hiddenNote(0), '');
  assert.equal(hiddenNote(3), '3 viewed hidden');
  assert.equal(clearNote(1), 'Inbox clear · 1 file viewed');
  assert.equal(clearNote(12), 'Inbox clear · 12 files viewed');
});

test('fallbackIndex: next kept, else previous kept, else -1', () => {
  assert.equal(fallbackIndex([true, false, true], 1), 2);
  assert.equal(fallbackIndex([true, false, false], 1), 0);
  assert.equal(fallbackIndex([true, true, false], 2), 1);
  assert.equal(fallbackIndex([false, false], 0), -1);
  assert.equal(fallbackIndex([], 0), -1);
  assert.equal(fallbackIndex([false, true], 1), 1); // kept: itself
  assert.equal(fallbackIndex([true, false], -1), 0); // no cursor: the first
});

test('foldWhy: the reasons, then nothing', () => {
  assert.equal(foldWhy(true, { loaded: false }), 'No diff loaded');
  assert.equal(foldWhy(true, { query: 'x', shut: [false] }), 'Folders stay open while the filter is set');
  assert.equal(foldWhy(true, { shut: [] }), 'No folders shown');
  assert.equal(foldWhy(true, { shut: [true, true] }), 'Every folder is already collapsed');
  assert.equal(foldWhy(false, { shut: [false] }), 'Every folder is already expanded');
  assert.equal(foldWhy(true, { shut: [true, false] }), '');
  assert.equal(foldWhy(false, { shut: [true, false] }), '');
});

test('totalText', () => {
  assert.equal(totalText(46, 46), '46 files');
  assert.equal(totalText(12, 46), '12 of 46 files');
  assert.equal(totalText(1, 1), '1 file');
  assert.equal(totalText(0, 1), '0 of 1 file');
});
