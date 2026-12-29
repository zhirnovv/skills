// node --test deck-ui/tests: the commit graph's lanes and ancestry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { layout, ancestors, isAncestor, orderPair, rangeIds } from '../graphlayout.js';

const byIdOf = (rows) => new Map(rows.map((r) => [r.id, r]));
const cols = (l) => Object.fromEntries(l.rows.map((r) => [r.id, r.col]));
const allSegs = (l) => l.rows.flatMap((r) => r.segs);

function checkRows(l) {
  for (const r of l.rows) {
    for (const s of r.segs) {
      for (const y of [s.y1, s.y2]) assert.ok(y >= 0 && y <= 1, `y ${y} out of the row in ${r.id}`);
      assert.ok(s.x1 >= 0 && s.x2 >= 0 && s.x1 < l.width && s.x2 < l.width, `x out of width in ${r.id}`);
    }
  }
}

test('linear chain stays in one lane and converges on base', () => {
  const rows = [{ id: 'c3', parents: ['c2'] }, { id: 'c2', parents: ['c1'] }, { id: 'c1', parents: ['base'] }, { id: 'base', parents: [] }];
  const l = layout(rows);
  assert.equal(l.width, 1);
  assert.deepEqual(cols(l), { c3: 0, c2: 0, c1: 0, base: 0 });
  assert.deepEqual(l.rows[0].segs, [{ x1: 0, y1: 0.5, x2: 0, y2: 1 }]);
  assert.deepEqual(l.rows[1].segs, [{ x1: 0, y1: 0, x2: 0, y2: 0.5 }, { x1: 0, y1: 0.5, x2: 0, y2: 1 }]);
  assert.deepEqual(l.rows[3].segs, [{ x1: 0, y1: 0, x2: 0, y2: 0.5 }]);
  checkRows(l);
});

test('merge M(c2, s2) over c1: the side lane opens right and converges back', () => {
  const rows = [
    { id: 'c3', parents: ['M'] }, { id: 'M', parents: ['c2', 's2'] }, { id: 's2', parents: ['s1'] },
    { id: 's1', parents: ['c1'] }, { id: 'c2', parents: ['c1'] }, { id: 'c1', parents: ['base'] }, { id: 'base', parents: [] },
  ];
  const l = layout(rows);
  assert.equal(l.width, 2);
  assert.deepEqual(cols(l), { c3: 0, M: 0, s2: 1, s1: 1, c2: 0, c1: 0, base: 0 });
  const m = l.rows[1].segs;
  assert.ok(m.some((s) => s.x1 === 0 && s.y1 === 0.5 && s.x2 === 1 && s.y2 === 1), 'M opens the side lane');
  // s2's row: lane 0 passes through (expects c2), lane 1 converges on s2
  assert.ok(l.rows[2].segs.some((s) => s.x1 === 0 && s.x2 === 0 && s.y1 === 0 && s.y2 === 1));
  // s1's parent c1 is expected nowhere yet (lane 0 expects c2): s1 keeps lane 1
  // c2 then expects c1 in lane 0 too; c1's row converges both lanes
  const c1 = l.rows[5].segs.filter((s) => s.y2 === 0.5);
  assert.deepEqual(c1.map((s) => s.x1).sort(), [0, 1]);
  checkRows(l);
});

test('fork converging: two tips on one parent', () => {
  const rows = [{ id: 'a', parents: ['p'] }, { id: 'b', parents: ['p'] }, { id: 'p', parents: [] }];
  const l = layout(rows);
  assert.deepEqual(cols(l), { a: 0, b: 1, p: 0 });
  assert.deepEqual(l.rows[1].segs.filter((s) => s.x1 === 1 && s.y1 === 0.5), [{ x1: 1, y1: 0.5, x2: 1, y2: 1 }]);
  assert.deepEqual(l.rows[2].segs, [{ x1: 0, y1: 0, x2: 0, y2: 0.5 }, { x1: 1, y1: 0, x2: 0, y2: 0.5 }]);
  checkRows(l);
});

test('a parent outside the rows is a stub, and frees the lane', () => {
  const rows = [{ id: 'M', parents: ['c1', 'dev9'] }, { id: 'c1', parents: ['base'] }, { id: 'base', parents: [] }];
  const l = layout(rows);
  const stubs = allSegs(l).filter((s) => s.stub);
  assert.equal(stubs.length, 1);
  assert.deepEqual(stubs[0], { x1: 0, y1: 0.5, x2: 1, y2: 1, stub: true });
  assert.ok(!l.rows[1].segs.some((s) => s.x1 === 1), 'nothing continues in the stub lane');
  checkRows(l);
});

test('worktree on top goes into HEAD; truncated rows end in a stubbed more row', () => {
  const rows = [{ id: 'worktree', parents: ['c2'] }, { id: 'c2', parents: ['c1'] }, { id: 'c1', parents: ['c0'] }, { id: 'more', parents: [] }];
  const l = layout(rows);
  assert.deepEqual(cols(l), { worktree: 0, c2: 0, c1: 0, more: 0 });
  assert.deepEqual(l.rows[2].segs, [{ x1: 0, y1: 0, x2: 0, y2: 0.5 }, { x1: 0, y1: 0.5, x2: 0, y2: 1, stub: true }]);
  assert.deepEqual(l.rows[3].segs, []);
  checkRows(l);
});

test('lanes are reused once freed', () => {
  const rows = [
    { id: 'M2', parents: ['M1', 'y'] }, { id: 'y', parents: ['M1'] },
    { id: 'M1', parents: ['c', 'x'] }, { id: 'x', parents: ['c'] }, { id: 'c', parents: [] },
  ];
  const l = layout(rows);
  assert.equal(l.width, 2);
  assert.deepEqual(cols(l), { M2: 0, y: 1, M1: 0, x: 1, c: 0 });
  checkRows(l);
});

test('layout is deterministic', () => {
  const rows = [
    { id: 'c3', parents: ['M'] }, { id: 'M', parents: ['c2', 's2'] }, { id: 's2', parents: ['s1'] },
    { id: 's1', parents: ['c1'] }, { id: 'c2', parents: ['c1'] }, { id: 'c1', parents: ['base'] }, { id: 'base', parents: [] },
  ];
  assert.deepEqual(layout(rows), layout(rows.map((r) => ({ ...r }))));
});

test('octopus: each extra parent gets a lane', () => {
  const rows = [{ id: 'O', parents: ['a', 'b', 'c'] }, { id: 'c', parents: ['r'] }, { id: 'b', parents: ['r'] }, { id: 'a', parents: ['r'] }, { id: 'r', parents: [] }];
  const l = layout(rows);
  assert.equal(l.width, 3);
  assert.deepEqual(cols(l), { O: 0, c: 2, b: 1, a: 0, r: 0 });
  checkRows(l);
});

const G = [
  { id: 'worktree', parents: ['c3'] }, { id: 'c3', parents: ['M'] }, { id: 'M', parents: ['c2', 's2'] },
  { id: 's2', parents: ['s1'] }, { id: 's1', parents: ['c1'] }, { id: 'c2', parents: ['c1'] },
  { id: 'c1', parents: ['base'] }, { id: 'base', parents: [] },
];

test('ancestors and isAncestor', () => {
  const b = byIdOf(G);
  assert.deepEqual([...ancestors(b, 's2')].sort(), ['base', 'c1', 's1', 's2']);
  assert.ok(isAncestor(b, 'c1', 'c3'));
  assert.ok(isAncestor(b, 's1', 'M'));
  assert.ok(!isAncestor(b, 'c3', 'c1'));
  assert.ok(isAncestor(b, 'c2', 'c2'));
});

test('orderPair: older..newer either way, siblings refused, worktree newest', () => {
  const b = byIdOf(G);
  assert.deepEqual(orderPair(b, 'c1', 'c3'), { from: 'c1', to: 'c3' });
  assert.deepEqual(orderPair(b, 'c3', 'c1'), { from: 'c1', to: 'c3' });
  assert.equal(orderPair(b, 's1', 'c2'), null);
  assert.equal(orderPair(b, 'c2', 's2'), null);
  assert.deepEqual(orderPair(b, 'worktree', 's1'), { from: 's1', to: 'worktree' });
  assert.deepEqual(orderPair(b, 'c2', 'c2'), { from: 'c2', to: 'c2' });
});

test('rangeIds: what the diff holds', () => {
  const b = byIdOf(G);
  assert.deepEqual([...rangeIds(b, 'c2', 'c2')], ['c2']);
  assert.deepEqual([...rangeIds(b, 'M', 'M')].sort(), ['M', 's1', 's2']);
  assert.deepEqual([...rangeIds(b, 'c2', 'c3')].sort(), ['M', 'c2', 'c3', 's1', 's2']);
  assert.deepEqual([...rangeIds(b, 's1', 'M')].sort(), ['M', 'c2', 's1', 's2']);
  assert.deepEqual([...rangeIds(b, 'c1', 'worktree')].sort(), ['M', 'c1', 'c2', 'c3', 's1', 's2', 'worktree']);
  assert.deepEqual([...rangeIds(b, 'worktree', 'worktree')], ['worktree']);
  assert.deepEqual([...rangeIds(b, 'gone', 'c3')], []);
  const root = byIdOf([{ id: 'b', parents: ['a'] }, { id: 'a', parents: [] }]);
  assert.deepEqual([...rangeIds(root, 'a', 'b')].sort(), ['a', 'b']);
});

test('uncommitted changes on a branch with no commits: the lane runs into the base row', () => {
  const lay = layout([{ id: 'worktree', parents: ['base'] }, { id: 'base', parents: [] }]);
  assert.ok(lay.rows[0].segs.length && lay.rows[0].segs.every((s) => !s.stub));
  assert.ok(lay.rows[1].segs.length);
});
