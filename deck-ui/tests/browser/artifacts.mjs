import { up, ok, sleep } from './lib.mjs';
import fs from 'fs';
const x = await up(({ g, D, T, w }) => {
  w('project/CONTEXT.md', 'Goal: try it. See [note](materials/n.md).\n');
  g('worktree', 'add', '-qb', 'other', T + '/other');
});
const { p, url, D, B } = x;
p.setDefaultTimeout(5000);
const st = () =>
  p.evaluate(() => ({
    open: document.querySelector('#reader').open,
    hash: location.hash,
    code: document.querySelector('#go-code').ariaPressed,
    art: document.querySelector('#go-artifacts').ariaPressed,
    wt: deck.S.wt.split('/').pop(),
    surf: deck.S.surface,
    sel: deck.S.structurePath,
  }));
await p.goto(url('&view=structure'));
await sleep(1500);
ok('unread count', (await p.textContent('#unread-artifacts')) === '3', await p.textContent('#unread-artifacts'));
const a = await p.evaluate(() =>
  [...document.querySelectorAll('#top .row > *')].filter((e) => e.offsetWidth).map((e) => e.id || e.className),
);
console.log('  ', a.join(' '));
await x.shot('v1');
await p.keyboard.press('j');
await p.keyboard.press('j');
const before = await st();
await p.click('#go-artifacts');
await sleep(900);
let s = await st();
ok('opens', s.open && s.art === 'true' && s.code === 'false', JSON.stringify(s));
await x.shot('v2');
await p.click('.doc-row[title="project/CONTEXT.md"]');
await sleep(500);
ok('context page', (await p.textContent('#reader-body')).includes('Goal: try it'));
await p.click('#reader-body a');
await sleep(500);
ok('context links to a page', (await p.textContent('#reader-body')).includes('Text.'), await p.textContent('#reader-body'));
await p.click('#go-code');
await sleep(500);
s = await st();
ok('back to the same place', !s.open && s.sel === before.sel && !s.hash, JSON.stringify([before, s]));
await p.keyboard.press('Space');
await p.keyboard.press('Escape');
await sleep(200);
await p.evaluate(() => document.activeElement.blur());
await p.click('#go-artifacts');
await sleep(600);
s = await st();
ok('returns to the last page', /n\.md/.test(s.hash), s.hash);
await p.focus('#go-artifacts');
await p.keyboard.press('j');
await sleep(500);
ok('j from the top bar', (await st()).hash !== s.hash);
await p.keyboard.press('Escape');
await sleep(500);
ok('Escape goes back', !(await st()).open);
await p.evaluate(() => import('/structure.js').then((m) => m.setSurface('code')));
await sleep(700);
await p.evaluate(() => document.activeElement.blur());
await p.keyboard.press('Shift+A');
await sleep(700);
ok('A', (await st()).open);
await p.reload();
await sleep(1200);
ok('reload stays', (await st()).open);
await p.selectOption('#wt', { index: 1 });
await sleep(1500);
s = await st();
ok('other worktree, still Artifacts', s.open && s.wt === 'other', JSON.stringify(s));
ok('empty state', (await p.textContent('#reader-body')).includes('Nothing here yet'));
await x.shot('v3');
await p.goBack();
await sleep(1200);
console.log('   back', JSON.stringify(await st()));
await p.goBack();
await sleep(1200);
console.log('   back', JSON.stringify(await st()));
for (const [w, n] of [
  [1100, 'v4'],
  [390, 'v5'],
]) {
  await p.setViewportSize({ width: w, height: 800 });
  await p.goto(url('&view=structure#artifact=n.md'));
  await p.reload();
  await sleep(1000);
  const o = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  ok('fits ' + w, o <= 0, o);
  await x.shot(n + '');
  await p.click('#go-code');
  await sleep(600);
  await x.shot(n + 'b');
}
await p.setViewportSize({ width: 1500, height: 900 });
await p.goto('about:blank');
await p.goto(url('&mode=worktree&file=src/a.js'));
await sleep(1300);
await p.keyboard.press('Shift+A');
await sleep(800);
await p.keyboard.press('c');
await sleep(200);
ok('c copies the link', /Link copied/.test(await p.innerText('#copy-artifact')));
await p.keyboard.press('Shift+C');
await sleep(900);
s = await st();
ok(
  'C: commits',
  !s.open && s.surf === 'commits' && !s.hash && (await p.evaluate(() => !!document.activeElement.dataset.sha)),
  JSON.stringify(s),
);
await p.keyboard.press('Shift+A');
await sleep(700);
await p.keyboard.press('Shift+C');
await sleep(700);
s = await st();
ok('C over the commits', !s.open && s.surf === 'commits' && !s.hash);
await p.goto('about:blank');
await p.goto(url('&view=structure#artifact=n.md'));
await sleep(1300);
await p.keyboard.press('Shift+C');
await sleep(700);
s = await st();
ok('C from a direct link', !s.open && s.surf === 'commits' && !s.hash, JSON.stringify(s));
x.done();
