import { up, ok, sleep } from './lib.mjs';
const x = await up(({ w, g, L }) => {
  for (let i = 0; i < 500; i++) w(`pkg/d${i}/s/f.js`, L('q').slice(0, 300));
});
const { p, url, c, w } = x;
let slow = {},
  fail = {};
await p.route('**/api/**', async (r) => {
  const u = r.request().url();
  for (const k in slow) if (u.includes('/api/' + k)) await sleep(slow[k]);
  for (const k in fail) if (fail[k] && u.includes(k)) return r.fulfill({ status: 500, body: '{"error":"boom"}' });
  r.continue().catch(() => {});
});
slow = { diff: 5000, graph: 5000 };
const t = Date.now();
await p.goto(url('&view=code#artifact=toc.html'));
await p.waitForSelector('#reader-body iframe', { timeout: 9000 });
ok('artifact before the diff', Date.now() - t < 4000, Date.now() - t);
console.log('   artifact after', Date.now() - t, 'ms');
slow = {};
const fr = () => p.frames().find((f) => f !== p.mainFrame());
await sleep(600);
await fr().click('#go');
await sleep(400);
ok('# link scrolls in the page', await fr().evaluate(() => scrollY > 1500 && !!document.querySelector('#far')));
const [n] = await Promise.all([
  c.waitForEvent('page', { timeout: 4000 }).catch(() => null),
  (async () => {
    await fr().evaluate(() => scrollTo(0, 0));
    await fr().click('#ext');
  })(),
]);
ok('web link opens a tab', n && /example\.com/.test(n.url()), n && n.url());
if (n) await n.close();
await fr().click('#rel');
await sleep(300);
ok('other links stay put', await fr().evaluate(() => document.body.innerText.includes('Artifact unavailable')));
fail = { 'name=n.md': 1 };
await p.evaluate(() => {
  location.hash = 'artifact=n.md';
});
await sleep(200);
await p.reload();
await sleep(900);
ok('Retry offered', !!(await p.$('#reader-body button')));
fail = {};
await p.click('#reader-body button');
await sleep(700);
ok('Retry works', (await p.textContent('#reader-body')).includes('Text.'));
// Back while a load is slow
await p.goto(url('&mode=worktree&view=code'));
await p.waitForSelector('section.file');
await sleep(1500);
const big = await p.evaluate(async () => {
  const { foldAll } = await import('/keys/cursor.js');
  const o = { n: deck.S.folders.size };
  for (const [k, v] of [
    ['close', true],
    ['open', false],
  ]) {
    const t = performance.now();
    foldAll(v);
    document.body.offsetTop;
    o[k] = Math.round(performance.now() - t);
  }
  return o;
});
console.log('   fold all', JSON.stringify(big));
ok('fold all quick', big.close < 1500 && big.open < 1500);
await p.evaluate(async () => {
  const { foldAll } = await import('/keys/cursor.js');
  foldAll(true);
});
await p.reload();
await sleep(2500);
ok('folds kept', await p.evaluate(() => [...deck.S.folders.values()].every((d) => d.collapsed && d.treeShut)));
await p.evaluate(() => import('/structure.js').then((m) => m.setSurface('commits')));
await sleep(400);
await p.evaluate(async () => {
  const { pickCommit } = await import('/graph.js');
  pickCommit(deck.S.log.nodes[0].sha);
});
await sleep(1500);
slow = { diff: 3000 };
await p.goBack();
await sleep(500);
const s1 = await p.evaluate(() => document.body.dataset.surface);
const want = await p.evaluate(() => deck.S.surface);
ok('Back shows the level at once', s1 === want, s1 + ' ' + want);
await p.evaluate(() => import('/structure.js').then((m) => m.setSurface('structure')));
await sleep(3800);
ok('level picked meanwhile stays', (await p.evaluate(() => document.body.dataset.surface)) === 'structure');
slow = {};
x.done();
