// node --test deck-ui/tests: moving between commits (commitnav.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { around, commitOrder, position, positionText, stepId, nextUnread, landing } from '../commitnav.js';

// The graph's rows, newest first: worktree, c3, c2, c1, base.
const rows = [
  { id: 'worktree', parents: ['c3'] },
  { id: 'c3', parents: ['c2'], node: {} },
  { id: 'c2', parents: ['c1'], node: {} },
  { id: 'c1', parents: ['base'], node: {} },
  { id: 'base', parents: [] },
];
const order = commitOrder(rows);
const set = (...ids) => (id) => ids.includes(id);

test('commitOrder: oldest first, the uncommitted changes last, no base / more', () => {
  assert.deepEqual(order, ['c1', 'c2', 'c3', 'worktree']);
  assert.deepEqual(commitOrder([{ id: 'c1', node: {} }, { id: 'more' }]), ['c1']);
  assert.deepEqual(commitOrder([]), []);
});

test('position and its text: one commit, a range, outside', () => {
  assert.deepEqual(position(order, 'c2', 'c2'), { lo: 2, hi: 2, n: 4 });
  assert.equal(positionText(position(order, 'c2', 'c2')), '2 / 4');
  assert.equal(positionText(position(order, 'c1', 'c3')), '1–3 / 4');
  assert.equal(positionText(position(order, 'c3', 'c1')), '1–3 / 4'); // ends in either order
  assert.equal(position(order, null, null), null);
  assert.equal(position(order, 'gone', 'gone'), null);
  assert.equal(positionText(null), '');
});

test('stepId: older from the older end, newer from the newer end', () => {
  assert.equal(stepId(order, 'c2', 'c2', -1), 'c1');
  assert.equal(stepId(order, 'c2', 'c2', 1), 'c3');
  assert.equal(stepId(order, 'c1', 'c1', -1), null);
  assert.equal(stepId(order, 'worktree', 'worktree', 1), null);
  assert.equal(stepId(order, 'c1', 'c3', -1), null);
  assert.equal(stepId(order, 'c1', 'c3', 1), 'worktree');
  // the whole branch: older is the newest node, newer nothing
  assert.equal(stepId(order, null, null, -1), 'worktree');
  assert.equal(stepId(order, null, null, 1), null);
  assert.equal(stepId([], null, null, -1), null);
});

test('around: the view between its neighbours, newest first, three rows at the ends too', () => {
  assert.deepEqual(around(order, 'c2', 'c2'), ['c3', 'here', 'c1']);
  assert.deepEqual(around(order, 'c1', 'c1'), ['c3', 'c2', 'here']);
  assert.deepEqual(around(order, 'worktree', 'worktree'), ['all', 'here', 'c3']);
  assert.deepEqual(around(order, null, null), ['here', 'worktree', 'c3']);
  assert.deepEqual(around(order, 'c2', 'c3'), ['worktree', 'here', 'c1']);
  assert.deepEqual(around(['c1'], 'c1', 'c1'), ['all', 'here']);
  assert.deepEqual(around(order, 'gone', 'gone'), []);
  assert.deepEqual(around([], null, null), []);
});

test('nextUnread: after the view, older to newer, wrapping, never the view itself', () => {
  const unread = set('c1', 'c3');
  assert.equal(nextUnread(order, unread, 'c1', 'c1'), 'c3');
  assert.equal(nextUnread(order, unread, 'c2', 'c2'), 'c3');
  assert.equal(nextUnread(order, unread, 'c3', 'c3'), 'c1'); // wraps round
  assert.equal(nextUnread(order, set('c2'), 'c2', 'c2'), null); // only the one on screen
  assert.equal(nextUnread(order, unread, 'c1', 'c3'), null); // both inside the range
  assert.equal(nextUnread(order, unread, null, null), 'c1'); // whole branch: the oldest
  assert.equal(nextUnread(order, set('worktree'), null, null), 'worktree');
  assert.equal(nextUnread(order, set(), 'c1', 'c1'), null);
});

test('landing: the oldest with something to read, else none (the Worktree view)', () => {
  assert.equal(landing(order, set('c2', 'c3')), 'c2');
  assert.equal(landing(order, set('worktree')), 'worktree');
  assert.equal(landing(order, set()), null);
  assert.equal(landing([], set('c1')), null);
});
