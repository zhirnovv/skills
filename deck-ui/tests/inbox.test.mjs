import test from 'node:test';
import assert from 'node:assert/strict';
import { visible, neighbors, connections, sibling, repoFile, codeRef } from '../inbox.js';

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

test('repo links resolve against the page and stay inside the repo', () => {
  assert.equal(repoFile('../../knowledge/a%20b.md'), '/knowledge/a b.md');
  assert.equal(repoFile('../../README.md'), '/README.md');
  assert.equal(repoFile('../app/a.go', '/knowledge/a.md'), '/app/a.go');
  assert.equal(repoFile('other.md', '/knowledge/a.md'), '/knowledge/other.md');
  assert.equal(repoFile('../docs/x.md', '/knowledge/a.md'), '/docs/x.md');
  for (const url of ['../../../x.md', '../../.git/x.md', '/etc/x.md', 'https://x.test/a.md', 'word',
    '../../a.md?x', '..%5C..%5Ca.md', '%FE.md', 'javascript:a.md', '../../../../x.md']) {
    assert.equal(repoFile(url), null, url);
  }
});

test('backlinks use the complete list and count each neighbor once', () => {
  const [a,b,c] = [{name:'a',links:['a','b','b','gone']},
    {name:'b',links:['a']}, {name:'c',links:['a']}];
  assert.deepEqual(connections([c,a,b],'a'), {related:[b], incoming:[c,b], count:2});
  assert.deepEqual(connections([a],'a'), {related:[], incoming:[], count:0});
});

test('Shared question state determines Inbox membership independently of local marks', () => {
  const open = {...items[1], status:'open'}, answered = {...items[0], status:'answered'};
  assert.deepEqual(visible([open, answered], marks, opts), [open]);
  assert.deepEqual(visible([open, answered], marks, {...opts, inbox:false, filter:'Answered question'}), [answered]);
});

test('The guide retains Done and answered steps and skips unlisted notes', () => {
  const guide = [{...items[1],step:1}, {...items[0],step:2,status:'answered'}];
  assert.deepEqual(visible([...guide, items[2]], marks, {...opts, guide:true}), guide);
});

test('a page links to code by file and name', () => {
  assert.deepEqual(codeRef('../../src/a.js#go'), { path: 'src/a.js', at: 'go' });
  assert.deepEqual(codeRef('../../src/a.js'), { path: 'src/a.js', at: '' });
  assert.deepEqual(codeRef('../src/a%20b.js#x', '/knowledge/n.md'), { path: 'src/a b.js', at: 'x' });
  for (const url of ['design.md', '../../README.md', 'nope.txt', 'https://x.dev/a.js', '../../../a.js', '../../src/a.js#a#b', '#a', null]) {
    assert.equal(codeRef(url), null, String(url));
  }
});
