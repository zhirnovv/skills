// node --test deck-ui/tests: how live data loads (oneatatime.js) and where
// started text is kept (drafts.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { oneAtATime } from '../oneatatime.js';

const tick = () => new Promise((r) => setTimeout(r));

test('oneAtATime: calls during a load share the next one, and each load finishes', async () => {
  const runs = [];
  const load = oneAtATime((args) => new Promise((done) => runs.push({ args, done })), (a, b) => ({ full: a.full || b.full }));
  const first = load({ full: false });
  const second = load({ full: true });
  assert.equal(load({ full: false }), second);
  assert.equal(runs.length, 1);
  runs[0].done('one');
  assert.equal(await first, 'one');
  await tick();
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1].args, { full: true });
  runs[1].done('two');
  assert.equal(await second, 'two');
});

test('oneAtATime: a failed load does not stop the next; reset abandons', async () => {
  const runs = [];
  const load = oneAtATime(() => new Promise((ok, fail) => runs.push({ ok, fail })));
  const a = load(), b = load();
  runs[0].fail(new Error('no'));
  await assert.rejects(a, /no/);
  await tick();
  runs[1].ok('fine');
  assert.equal(await b, 'fine');
  load();
  const waiting = load();
  load.reset();
  assert.equal(await waiting, undefined);
  load(); // starts at once, though the abandoned one never answered
  assert.equal(runs.length, 4);
  runs[2].ok(); // the abandoned one answers: the new one still runs
  await tick();
  load();
  assert.equal(runs.length, 4);
});

const kept = new Map();
let full = false;
globalThis.localStorage = {
  get length() { return kept.size; },
  key: (i) => [...kept.keys()][i] ?? null,
  getItem: (k) => kept.get(k) ?? null,
  setItem(k, v) { if (full) throw new Error('quota'); kept.set(k, v); },
  removeItem: (k) => kept.delete(k),
};
const { saveDraft, dropDraft, textOf, allDrafts, unsaved } = await import('../drafts.js');

test('drafts: kept per worktree until dropped or emptied', () => {
  saveDraft({ wt: '/a', key: 'reply:T-1', text: 'half a th' });
  saveDraft({ wt: '/a', key: 'reply:T-1', text: 'half a thought' });
  saveDraft({ wt: '/b', key: 'reply:T-1', text: 'other' });
  assert.equal(textOf('/a', 'reply:T-1'), 'half a thought');
  assert.equal(allDrafts().length, 2);
  dropDraft('/a', 'reply:T-1');
  assert.equal(textOf('/a', 'reply:T-1'), '');
  saveDraft({ wt: '/b', key: 'reply:T-1', text: '  \n' });
  assert.equal(allDrafts().length, 0);
});

test('drafts: text the browser will not store is held, and leaving asks', () => {
  full = true;
  saveDraft({ wt: '/a', key: 'answer:q.md', text: 'long' });
  assert.equal(unsaved(), true);
  assert.equal(textOf('/a', 'answer:q.md'), 'long');
  assert.equal(allDrafts().length, 1);
  full = false;
  saveDraft({ wt: '/a', key: 'answer:q.md', text: 'long' });
  assert.equal(unsaved(), false);
  kept.set('deck:draft:broken', '{');
  assert.equal(allDrafts().length, 1);
});
