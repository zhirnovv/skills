import { up, ok, sleep } from './lib.mjs';
import fs from 'fs';
const x = await up();
const { p, w, g, url, D } = x;
let slow = {},
  n = {};
await p.route('**/api/**', async (r) => {
  const u = r.request().url();
  for (const k in slow)
    if (u.includes('/api/' + k)) {
      n[k] = (n[k] || 0) + 1;
      if (slow[k] === 'fail') return r.fulfill({ status: 500, body: '{"error":"boom"}' });
      await sleep(slow[k]);
    }
  r.continue().catch(() => {});
});
await p.goto(url('&mode=worktree&view=code'));
await p.waitForSelector('section.file');
await sleep(1500);
// steady staging under a slow diff
slow = { diff: 1500, graph: 1500 };
n = {};
const t0 = Date.now(),
  tg = await p.evaluate(() => deck.S.diff.target);
let first = null,
  i = 0;
while (Date.now() - t0 < 12000) {
  w('src/z' + (i++ % 3) + '.js', 'z' + i + '\n');
  g('add', '-A');
  await sleep(400);
  if (!first && (await p.evaluate((t) => deck.S.diff.target !== t, tg))) first = Date.now() - t0;
}
ok('steady Git activity still refreshes', first && first < 6000, first);
console.log('   first refresh', first, 'ms, requests', JSON.stringify(n));
slow = {};
await sleep(3500);
ok('ends current', (await p.evaluate(() => deck.S.files.length)) >= 5);
// failed graph keeps the commits
const before = await p.evaluate(() => deck.S.log.nodes.length);
slow = { graph: 'fail' };
g('tag', 't1');
await sleep(1800);
ok('failed refresh keeps commits', (await p.evaluate(() => deck.S.log.nodes.length)) === before && before > 0);
slow = {};
// landing does not override a pick
slow = { graph: 2500 };
await p.goto(url('&view=code'));
await sleep(100);
await p.reload();
await sleep(900);
await p.evaluate(async () => {
  const { setCompare } = await import('/controls.js');
  setCompare('head');
});
await sleep(4000);
ok('slow landing leaves the pick', (await p.evaluate(() => deck.S.mode)) === 'head', await p.evaluate(() => deck.S.mode));
slow = {};
// The open file keeps its place
await p.goto(url('&mode=worktree&file=src/b.js'));
await sleep(1500);
const pv = () =>
  p.evaluate(() => ({
    f: deck.S.focus,
    tab: deck.S.tab,
    top: document.querySelector('#center').scrollTop,
    txt: document.querySelector('#file-view').textContent.length,
    t: deck.S.diff.target,
  }));
await p.click('#file-tabs button:has-text("Source")');
await sleep(400);
await p.evaluate(() => {
  document.querySelector('#center').scrollTop = 200;
});
await sleep(100);
const a = await pv();
w('src/a.js', fs.readFileSync(D + '/src/a.js', 'utf8') + 'more\n');
g('commit', '-qam', 'agent commit');
{
  const t0 = Date.now();
  await p.waitForFunction((t) => deck.S.diff.target !== t, a.t, { timeout: 15000 }).catch(() => {});
  console.log('   seen after', Date.now() - t0, 'ms');
  await sleep(500);
}
const b = await pv();
ok(
  'file, tab and scroll stay on a commit',
  b.t !== a.t && b.f === a.f && b.tab === 'Source' && b.top === a.top && a.top === 200,
  JSON.stringify([a, b]),
);
w('src/b.js', fs.readFileSync(D + '/src/b.js', 'utf8') + 'const LATEST = 1;\n');
g('add', '-A');
await sleep(2500);
const c = await pv();
ok('open file follows an edit', c.txt > b.txt && c.top === 200, JSON.stringify([b, c]));
g('rm', '-qf', '--cached', 'src/b.js');
fs.unlinkSync(D + '/src/b.js');
g('commit', '-qm', 'drop b');
await sleep(2500);
console.log('   after delete', JSON.stringify(await pv()));
await p.goto(url('&mode=worktree&view=structure'));
await sleep(1200);
await p.click('.st-row[data-path="src/a.js"] .st-add');
await sleep(300);
await p.keyboard.press('Escape');
await p.evaluate(() => document.querySelector('#st-list').focus());
const sel = await p.evaluate(() => deck.S.structurePath);
w('src/n.js', 'new\n');
g('add', '-A');
g('commit', '-qm', 'n');
await sleep(2500);
ok(
  'list keeps its row',
  (await p.evaluate(() => deck.S.structurePath)) === sel && (await p.locator('.st-row[data-path="src/n.js"]').count()) === 1,
);
x.done();
