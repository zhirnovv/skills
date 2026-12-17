import test from 'node:test';
import assert from 'node:assert/strict';
import { visible, neighbors, connections, sibling } from '../inbox.js';

const items = ['a','b','c'].map(name => ({name, title:'Note '+name, kind:'md', revision:'1'}));
const marks = {b:'1', c:'0'};
const opts = {inbox:true, filter:'', query:''};

test('Inbox follows the reading order and resurfaces edited files', () => {
  const pending = visible(items, marks, opts);
  assert.deepEqual(pending, [items[0], items[2]]);
  assert.equal(neighbors(pending, 'a').next.name, 'c');
  assert.equal(neighbors(pending, 'c').next, undefined);
  assert.equal(neighbors(pending, 'missing').next.name, 'a');
  assert.equal(neighbors([], 'missing').next, undefined);
});
test('All retains done items and search combines with the type filter', () => {
  assert.deepEqual(visible(items, marks, {...opts, inbox:false}), items);
  assert.deepEqual(visible(items, marks, {...opts, query:' NOTE C ', filter:'Markdown'}), [items[2]]);
  assert.deepEqual(visible(items, marks, {...opts, filter:'Architecture'}), []);
});

test('artifact link destinations stay within the worktree', () => {
  assert.equal(sibling('./two%20%231.html'), 'two #1.html');
  assert.equal(sibling('first.md'), 'first.md');
  for (const path of ['.hidden.md', '../two.md', 'one%2ftwo.md', 'one%5Ctwo.md',
    '//host/two.md', 'data:note.md', 'file:///two.md', '#other.md', '?next=a.md', '%FE.md', 'file.js']) {
    assert.equal(sibling(path), null, path);
  }
});

test('backlinks use the complete list and count each neighbor once', () => {
  const [a,b,c] = [{name:'a',links:['a','b','b','gone']},
    {name:'b',links:['a']}, {name:'c',links:['a']}];
  assert.deepEqual(connections([c,a,b],'a'), {related:[b], incoming:[c,b], count:2});
  assert.deepEqual(connections([a],'a'), {related:[], incoming:[], count:0});
});
