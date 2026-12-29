import test from 'node:test';
import assert from 'node:assert/strict';
import { target, opening, lineOf, newer } from '../overview-model.js';

test('links name a file and what to show in it', () => {
  assert.deepEqual(target('src/a.js#run'), { path: 'src/a.js', at: 'run', file: 'a.js' });
  assert.deepEqual(target('README.md'), { path: 'README.md', at: '', file: 'README.md' });
});

test('an older free-text context opens with its first paragraph', () => {
  assert.equal(opening('# Menus\n\n**Goal:** add menus.\n\n**Next:** test.'), '**Goal:** add menus.');
  assert.equal(opening(''), '');
});

test('a name finds its declaration, then its first use', () => {
  const lines = ['next();', 'function next() {}', '--ui-text: red;', 'nextItem'];
  assert.equal(lineOf('next', lines, [{ line: 2, text: 'function next()' }]), 2);
  assert.equal(lineOf('next', lines), 1);
  assert.equal(lineOf('--ui-text', lines), 3);
  assert.equal(lineOf('gone', lines), 0);
  // Declared below a line that only mentions it.
  const symbols = [{ line: 1, text: 'const w = list.find((x) => x.path === y)' }, { line: 2, text: 'export async function path(title)' }, { line: 3, text: 'func (s *Store) Save()' }];
  assert.equal(lineOf('path', [], symbols), 2);
  assert.equal(lineOf('Save', [], symbols), 3);
});

test('commits after the overview was written are counted', () => {
  const nodes = [{ date: '2026-01-02T00:00:00Z' }, { date: '2026-01-04T00:00:00Z' }];
  assert.equal(newer(nodes, Date.parse('2026-01-03T00:00:00Z') / 1000), 1);
  assert.equal(newer(nodes, null), 0);
});
