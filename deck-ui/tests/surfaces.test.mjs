import test from 'node:test';
import assert from 'node:assert/strict';
import { S, readUrl, viewQuery } from '../state.js';

function visit(search) {
  globalThis.location = { search };
  assert.equal(readUrl(), null);
}

test('new visits open history, explicit diff links keep their original target', () => {
  visit('?wt=/demo&base=main');
  assert.equal(S.surface, 'commits');
  assert.equal(S.landing, false);
  visit('?mode=commits&to=abc1234');
  assert.equal(S.surface, 'code');
  assert.equal(S.to, 'abc1234');
  visit('?view=structure');
  assert.equal(S.structure, true);
  assert.equal(S.mode, 'worktree');
  visit('?view=code');
  assert.equal(S.landing, true);
});

test('changing depth and restoring history preserve both ends, base and worktree', () => {
  visit('?wt=/demo&base=origin/main&mode=commits&from=aaa&to=bbb');
  const queries = ['commits', 'structure', 'code'].map(surface => {
    S.surface = surface;
    return viewQuery();
  });
  for (const i of [1, 0, 1, 2]) {
    visit(queries[i]);
    assert.equal(S.surface, ['commits', 'structure', 'code'][i]);
    assert.deepEqual([S.wt, S.base, S.mode, S.from, S.to], ['/demo', 'origin/main', 'commits', 'aaa', 'bbb']);
  }
});

test('whole-branch Code has a distinct shareable link from the commit list', () => {
  visit('?view=commits');
  const history = viewQuery();
  S.surface = 'code';
  const code = viewQuery();
  assert.notEqual(code, history);
  visit(code);
  assert.equal(S.surface, 'code');
  assert.equal(S.landing, false);
  assert.equal(S.mode, 'worktree');
});
