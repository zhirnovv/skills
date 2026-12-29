import test from 'node:test';
import assert from 'node:assert/strict';
import { hierarchy, rowsOf, notesOf, outline } from '../structure-model.js';

const files = [
  { path: 'lib/mail.js', oldPath: 'src/send.js', status: 'renamed' },
  { path: 'legacy/config', status: 'deleted' },
  { path: 'lib/parser.js', status: 'added' },
];
const keys = (tree, folds = new Map(), search) => rowsOf(tree.root, folds, search).map(r => r.node.key);

test('moves count once and deleted paths still have a parent on the old side', () => {
  const tree = hierarchy(files);
  assert.equal(tree.root.count, 3);
  assert.equal(tree.entries.get('lib/').count, 2);
  assert.equal(tree.entries.get('legacy/').newSide, false);
  assert.deepEqual(keys(tree), ['legacy/', 'legacy/config', 'lib/', 'lib/mail.js', 'lib/parser.js']);
});

test('file and folder replacements have different keys', () => {
  const tree = hierarchy([{ path: 'lib', status: 'deleted' }, { path: 'lib/file', status: 'added' }]);
  assert.deepEqual(keys(tree), ['lib/', 'lib/file', 'lib']);
  assert.equal(tree.entries.get('lib').newSide, false);
  assert.equal(tree.entries.get('lib/').newSide, true);
});

test('neighbours include siblings at both ends of a move, everything folds untouched subtrees', () => {
  const paths = ['src/other.js', 'lib/other.js', 'lib/nested/a', 'outside/secret', 'legacy/kept'];
  const near = hierarchy(files, paths, 'neighbours');
  assert.equal(near.entries.get('legacy/').newSide, true);
  assert.ok(near.entries.has('src/other.js'));
  assert.ok(near.entries.has('lib/other.js'));
  assert.equal(near.entries.has('lib/nested/'), false);
  assert.equal(near.entries.has('outside/'), false);
  const all = hierarchy(files, paths, 'all');
  assert.ok(keys(all).includes('outside/'));
  assert.ok(!keys(all).includes('outside/secret'));
  assert.deepEqual(keys(all, new Map(), 'secret'), ['outside/', 'outside/secret']);
});

test('search matches previous names and Markdown explanations without altering folds', () => {
  const notes = notesOf('# Guide\n- `lib/`: Helpers\n- `lib/mail.js` — Send receipts\n- unrelated');
  assert.equal(notes.size, 2);
  const tree = hierarchy(files, [], 'changes', notes);
  const folds = new Map([['lib/', false]]);
  for (const q of ['SEND.JS', 'receipts']) assert.deepEqual(keys(tree, folds, q), ['lib/', 'lib/mail.js']);
  assert.equal(keys(tree, folds).includes('lib/mail.js'), false);
});

test('outline keeps one-based line numbers and ignores unknown file types', () => {
  assert.deepEqual(outline('db.py', ['# setup', 'async def connect():']), [{ line: 2, text: 'async def connect()' }]);
  assert.equal(outline('app.go', ['func (m M) Start() {']).length, 1);
  assert.equal(outline('a.ts', ['export const run = async () => {']).length, 1);
  assert.deepEqual(outline('test.txt', ['def no():']), []);
});

test('large trees start at the first meaningful level and search reaches folded files', () => {
  const files = Array.from({ length: 1000 }, (_, i) => ({ path: 'src/group' + i % 5 + '/item' + i }));
  const tree = hierarchy(files);
  assert.equal(keys(tree).length, 6);
  assert.deepEqual(keys(tree, new Map(), 'item999'), ['src/', 'src/group4/', 'src/group4/item999']);
});
