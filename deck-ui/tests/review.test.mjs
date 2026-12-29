// node --test deck-ui/tests: viewed state derived in the page (review.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { seenKey, keysOf, keysOfUnits, dedupe, fileState, nodeState, ingest, applyEvent, reviewEntries, unitEntries, chunkKeys, pieceSeen, adoptKeys, settled } from '../review.js';

const P = (unit, pid, extra = {}) => ({ unit, path: 'f', pid, seen: false, n: 0, rb: false, via: null, ...extra });
const R = (pid, pieces, extra = {}) => ({ pid, unit: null, seen: false, n: 0, rb: false, pieces, ...extra });
const seenOf = (...entries) => {
  const m = new Map();
  ingest(m, entries.map(([path, pid, on, n]) => ({ path, pid, on, n })));
  return m;
};

test('fileState: every piece seen is viewed; some is partly; none unread', () => {
  const r = R('own', [P('c2', 'p2'), P('c1', 'p1')]);
  assert.equal(fileState(r, 'f', seenOf(['f', 'p1', true, 3], ['f', 'p2', true, 4])).state, 'viewed');
  const part = fileState(r, 'f', seenOf(['f', 'p1', true, 3]));
  assert.deepEqual([part.state, part.k, part.n], ['partly', 1, 2]);
  assert.equal(fileState(r, 'f', new Map()).state, 'unread');
});

test('fileState falls back to the review values for keys the map lacks', () => {
  const r = R('own', [P('c1', 'p1', { seen: true, n: 2 })]);
  assert.equal(fileState(r, 'f', new Map()).state, 'viewed');
});

test('ownWins: own key marked after never-touched pieces makes it viewed, and lists them', () => {
  const r = R('own', [P('c4', 'p4'), P('c3', 'p3')]);
  const st = fileState(r, 'f', seenOf(['f', 'own', true, 7]));
  assert.equal(st.state, 'viewed');
  assert.ok(st.ownWins);
  assert.deepEqual(st.uncovered.map((p) => p.pid), ['p4', 'p3']);
});

test('a piece unmarked after the own mark defeats ownWins', () => {
  const r = R('own', [P('c2', 'p2'), P('c1', 'p1')]);
  const st = fileState(r, 'f', seenOf(['f', 'own', true, 5], ['f', 'p1', false, 9], ['f', 'p2', true, 5]));
  assert.equal(st.ownWins, false);
  assert.equal(st.state, 'partly');
});

test('a piece read through its alias (via) counts as seen', () => {
  const r = R('own', [P('c1', 'p1', { via: { path: 'f', pid: 'old', n: 2 } })]);
  assert.equal(fileState(r, 'f', seenOf(['f', 'old', true, 2])).state, 'viewed');
  // the via key unmarked since: unread again
  assert.equal(fileState(r, 'f', seenOf(['f', 'old', false, 8])).state, 'unread');
});

test('changed comes from unseen pieces only', () => {
  const r = R('own', [P('c2', 'p2', { rb: true }), P('c1', 'p1')]);
  assert.equal(fileState(r, 'f', new Map()).state, 'changed');
  // the rb piece seen: no longer changed
  const r2 = R('own', [P('c2', 'p2', { rb: true }), P('c1', 'p1')]);
  assert.equal(fileState(r2, 'f', seenOf(['f', 'p2', true, 3])).state, 'partly');
  // a view without pieces uses review.rb
  assert.equal(fileState(R('own', null, { rb: true }), 'f', new Map()).state, 'changed');
  assert.equal(fileState(R('own', null, { rb: true }), 'f', seenOf(['f', 'own', true, 3])).state, 'viewed');
});

test('none: no pid', () => {
  assert.equal(fileState(null, 'f', new Map()).state, 'none');
  assert.equal(fileState({ pid: null }, 'f', new Map()).state, 'none');
});

test('nodeState: unknown, empty, read, changed, partly, unread', () => {
  const u = (pid, extra = {}) => ({ path: 'f', pid, seen: false, n: 0, rb: false, via: null, ...extra });
  assert.equal(nodeState(null, new Map()).state, 'unknown');
  assert.equal(nodeState([], new Map()).state, 'empty');
  const s = seenOf(['f', 'a', true, 1]);
  assert.equal(nodeState([u('a')], s).state, 'read');
  assert.deepEqual(nodeState([u('a'), u('b')], s), { state: 'partly', k: 1, n: 2 });
  assert.equal(nodeState([u('a'), u('b', { rb: true })], s).state, 'changed');
  assert.equal(nodeState([u('b')], s).state, 'unread');
  assert.equal(nodeState([u('b', { via: { path: 'f', pid: 'a', n: 1 } })], s).state, 'read');
});

test('keysOf: own and pieces, deduped with the piece winning; via keys on unmark', () => {
  const single = { pid: 'p1', unit: 'c1', seen: false, n: 0, rb: false, pieces: [P('c1', 'p1')] };
  assert.deepEqual(keysOf(single, 'f'), [{ path: 'f', pid: 'p1', unit: 'c1' }]);
  const r = R('p1', [P('c2', 'p2', { via: { path: 'f', pid: 'old', n: 1 } }), P('c1', 'p1')]);
  assert.deepEqual(keysOf(r, 'f'), [{ path: 'f', pid: 'p1', unit: 'c1' }, { path: 'f', pid: 'p2', unit: 'c2' }]);
  assert.deepEqual(keysOf(r, 'f', { unmark: true }).map((k) => k.pid), ['p1', 'p2', 'old']);
  assert.deepEqual(keysOf(null, 'f'), []);
  assert.deepEqual(keysOfUnits([{ path: 'a', pid: 'x', via: { path: 'a', pid: 'y', n: 1 } }], 'c9', { unmark: true }),
    [{ path: 'a', pid: 'x', unit: 'c9' }, { path: 'a', pid: 'y', unit: null }]);
  assert.deepEqual(dedupe([{ path: 'a', pid: 'x', unit: null }, { path: 'b', pid: 'y', unit: null }, { path: 'a', pid: 'x', unit: 'c' }]),
    [{ path: 'a', pid: 'x', unit: 'c' }, { path: 'b', pid: 'y', unit: null }]);
});

test('ingest: a larger n wins; pending keys keep the local value', () => {
  const m = new Map();
  ingest(m, [{ path: 'f', pid: 'a', on: true, n: 5 }]);
  ingest(m, [{ path: 'f', pid: 'a', on: false, n: 3 }]);
  assert.deepEqual(m.get(seenKey('f', 'a')), { on: true, n: 5 });
  ingest(m, [{ path: 'f', pid: 'a', on: false, n: 6 }]);
  assert.deepEqual(m.get(seenKey('f', 'a')), { on: false, n: 6 });
  m.set(seenKey('f', 'b'), { on: true, n: 1e15 });
  ingest(m, [{ path: 'f', pid: 'b', on: false, n: 1e16 }], new Map([[seenKey('f', 'b'), {}]]));
  assert.deepEqual(m.get(seenKey('f', 'b')), { on: true, n: 1e15 });
});

test('applyEvent numbers keys from ev.from', () => {
  const m = new Map();
  applyEvent(m, { from: 10, keys: [['f', 'a', 'mark'], ['g', 'b', 'unmark']] });
  assert.deepEqual(m.get(seenKey('f', 'a')), { on: true, n: 10 });
  assert.deepEqual(m.get(seenKey('g', 'b')), { on: false, n: 11 });
});

test('entries of a review and of units include via keys as on', () => {
  const r = R('own', [P('c1', 'p1', { via: { path: 'f', pid: 'old', n: 4 } })], { seen: true, n: 2 });
  assert.deepEqual(reviewEntries(r, 'f'), [
    { path: 'f', pid: 'own', on: true, n: 2 }, { path: 'f', pid: 'p1', on: false, n: 0 }, { path: 'f', pid: 'old', on: true, n: 4 }]);
  assert.deepEqual(unitEntries(null), []);
  assert.ok(pieceSeen(new Map(), { path: 'f', pid: 'x', seen: true }));
});

test('chunkKeys: by count and by bytes', () => {
  const keys = Array.from({ length: 5 }, (_, i) => ({ path: 'p' + i, pid: 'x', unit: null }));
  assert.deepEqual(chunkKeys(keys, 2).map((c) => c.length), [2, 2, 1]);
  const one = JSON.stringify(keys[0]).length + 1;
  assert.deepEqual(chunkKeys(keys, 100, one * 3).map((c) => c.length), [3, 2]);
  assert.deepEqual(chunkKeys([]), []);
});

test('keysOf: a view without pieces writes its covered units too, and their via keys on unmark', () => {
  const r = R('own', null, { covers: [P('m', 'pm', { via: { path: 'f', pid: 'old' } })] });
  assert.deepEqual(keysOf(r, 'f'), [{ path: 'f', pid: 'own', unit: null }, { path: 'f', pid: 'pm', unit: 'm' }]);
  assert.equal(keysOf(r, 'f', { unmark: true }).length, 3);
  // its state still rests on its own key alone
  assert.equal(fileState(r, 'f', seenOf(['f', 'pm', true, 3])).state, 'unread');
  assert.equal(reviewEntries(r, 'f').length, 3);
});

test('adoptKeys: read units flagged adopt, while still on here', () => {
  const units = [P(null, 'p1', { adopt: true, seen: true, n: 2 }), P(null, 'p2', { adopt: false, seen: true })];
  assert.deepEqual(adoptKeys(units, new Map(), 'c1'), [{ path: 'f', pid: 'p1', unit: 'c1' }]);
  assert.deepEqual(adoptKeys(units, seenOf(['f', 'p1', false, 5]), 'c1'), []); // unmarked since
  assert.deepEqual(adoptKeys([P('c2', 'p3', { adopt: true, seen: true })], new Map()), [{ path: 'f', pid: 'p3', unit: 'c2' }]);
  assert.deepEqual(adoptKeys([P('worktree', 'p4', { adopt: true, seen: true })], new Map()), []);
});

test('ingest holds what comes for a pending key; settling keeps it when later', () => {
  const seen = new Map();
  const pending = new Map([[seenKey('f', 'p'), {}]]);
  const held = new Map();
  seen.set(seenKey('f', 'p'), { on: true, n: 1e15 });
  applyEvent(seen, { from: 11, keys: [['f', 'p', 'unmark']] }, pending, held);
  assert.deepEqual(seen.get(seenKey('f', 'p')), { on: true, n: 1e15 }); // the local toggle shows
  assert.deepEqual(held.get(seenKey('f', 'p')), { on: false, n: 11 });
  applyEvent(seen, { from: 9, keys: [['f', 'p', 'mark']] }, pending, held);
  assert.equal(held.get(seenKey('f', 'p')).n, 11); // an older one does not replace it
  // the toggle's own write was n 10: the other tab's later unmark wins
  assert.deepEqual(settled({ on: true, n: 10 }, held.get(seenKey('f', 'p'))), { on: false, n: 11 });
  assert.deepEqual(settled({ on: true, n: 12 }, held.get(seenKey('f', 'p'))), { on: true, n: 12 });
  assert.deepEqual(settled({ on: true, n: 12 }, undefined), { on: true, n: 12 });
});
