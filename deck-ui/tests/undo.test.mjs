// node --test deck-ui/tests: the viewed undo stack and its toast words (undo.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createUndo, revertKeys, groupText, undoneText } from '../undo.js';

const k = (path, pid = 'p') => ({ path, pid, unit: null });
const mark = (path, was = false) => ({ v: true, keys: [k(path)], was: [was], paths: [path] });

test('a stack: last in, first out; capped', () => {
  const u = createUndo(3);
  for (const p of ['a', 'b', 'c', 'd']) u.push(mark(p));
  assert.equal(u.size, 3);
  assert.deepEqual([u.pop(), u.pop(), u.pop()].map((e) => e.paths[0]), ['d', 'c', 'b']);
  assert.equal(u.pop(), null);
  assert.equal(u.top(), null);
});

test('merge joins the top group only for the same kind', () => {
  const u = createUndo();
  const a = u.push(mark('a'));
  const b = u.push(mark('b'), { merge: true });
  const c = u.push(mark('c'));
  assert.equal(a.group, b.group);
  assert.notEqual(b.group, c.group);
  const un = u.push({ v: false, keys: [k('d')], was: [true], paths: ['d'] }, { merge: true });
  assert.notEqual(un.group, c.group); // an unmark never joins marks
  assert.deepEqual(u.group(a.group).map((e) => e.paths[0]), ['a', 'b']);
});

test('popGroup takes the top run of one group, newest first', () => {
  const u = createUndo();
  const a = u.push(mark('a'));
  u.push(mark('b'), { merge: true });
  const c = u.push(mark('c'));
  assert.deepEqual(u.popGroup(a.group), []); // not on top
  assert.deepEqual(u.popGroup(c.group).map((e) => e.paths[0]), ['c']);
  assert.deepEqual(u.popGroup(a.group).map((e) => e.paths[0]), ['b', 'a']);
  assert.equal(u.size, 0);
  u.push(mark('x'));
  u.clear();
  assert.equal(u.size, 0);
});

test('revertKeys: only the keys the action changed', () => {
  const e = { v: true, keys: [k('a'), k('b'), k('c')], was: [false, true, false] };
  assert.deepEqual(revertKeys(e).map((x) => x.path), ['a', 'c']);
  const un = { v: false, keys: [k('a'), k('b')], was: [true, false] };
  assert.deepEqual(revertKeys(un).map((x) => x.path), ['a']);
});

test('groupText: one file, many files (deduped), unmarks, commits', () => {
  assert.equal(groupText([mark('src/foo.go')]), 'Viewed foo.go');
  assert.equal(groupText([mark('a/x.go'), mark('b/y.go'), mark('a/x.go')]), 'Viewed 2 files');
  assert.equal(groupText([{ v: false, keys: [], was: [], paths: ['z.py'] }]), 'Marked z.py not viewed');
  assert.equal(groupText([{ v: true, keys: [], was: [], label: '1a2b3c4' }]), 'Marked 1a2b3c4 read');
  assert.equal(groupText([{ v: true, label: 'a' }, { v: true, label: 'b' }]), 'Marked 2 commits read');
  assert.equal(groupText([]), '');
  assert.equal(undoneText([mark('foo.go')]), 'Undid: Viewed foo.go');
});
