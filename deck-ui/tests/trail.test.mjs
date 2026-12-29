import test from 'node:test';
import assert from 'node:assert/strict';
import { cameFrom, levelOf } from '../trail-model.js';

const at = (q, did) => ({ q: '?wt=/w' + q, did });
const on = '?wt=/w&mode=worktree&file=src/b.js';

test('levels', () => {
  assert.equal(levelOf(new URLSearchParams('wt=/w')), 'commits');
  assert.equal(levelOf(new URLSearchParams('wt=/w&mode=head')), 'code');
  assert.equal(levelOf(new URLSearchParams('mode=commits&view=structure')), 'structure');
  assert.equal(levelOf(new URLSearchParams('view=toString')), 'commits');
});

test('nothing to name', () => {
  assert.equal(cameFrom(null, on), null);
  assert.equal(cameFrom({}, on), null);
  assert.equal(cameFrom(at('&mode=worktree&file=a'), '?wt=/w&view=structure'), null);
  assert.equal(cameFrom(at('&view=structure'), '?wt=/w&view=commits'), null);
});

test('steps down need no name, unless something was clicked', () => {
  assert.equal(cameFrom(at('&view=structure'), on).step, true);
  assert.equal(cameFrom(at('&view=commits'), '?wt=/w&view=structure&mode=commits&to=1').step, true);
  const link = cameFrom(at('&view=commits', 'Watch b'), on);
  assert.deepEqual([link.step, link.up, link.name, link.did], [false, true, 'branch', 'Watch b']);
});

test('names what sets the earlier view apart', () => {
  assert.equal(cameFrom(at('&mode=worktree&file=src/a.js'), on).file, 'src/a.js');
  assert.equal(cameFrom(at('&mode=worktree&file=src/a.js'), on).name, 'file');
  const commit = cameFrom(at('&mode=commits&to=1&file=src/b.js'), '?wt=/w&mode=commits&to=2&file=src/b.js');
  assert.deepEqual([commit.name, commit.to, commit.up], ['change', '1', false]);
  assert.equal(cameFrom(at('&mode=commits&to=1&view=structure'), on).name, 'change');
  assert.equal(cameFrom(at('&mode=commits&to=1&file=a'), '?wt=/w&view=structure').name, 'change');
  const other = cameFrom({ q: '?wt=/x&view=commits' }, on);
  assert.deepEqual([other.name, other.wt, other.up], ['worktree', '/x', false]);
});

test('from a page: its title, and what was clicked', () => {
  const o = cameFrom({ q: '?wt=/a&view=commits', did: 'the queue', page: 'Design' }, '?wt=/a&mode=worktree&view=code&file=a.js');
  assert.deepEqual([o.name, o.page, o.did, o.up, o.step], ['page', 'Design', 'the queue', false, false]);
});
