import test from 'node:test';
import assert from 'node:assert/strict';
import { visible, neighbors } from '../inbox.js';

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
