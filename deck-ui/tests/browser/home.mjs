import { up, ok, sleep } from './lib.mjs';
const x = await up();
const { p, url } = x;
p.setDefaultTimeout(5000);
const st = () =>
  p.evaluate(() => ({
    open: document.querySelector('#reader').open,
    hash: location.hash,
    surf: deck.S.surface,
    win: deck.S.layout.win,
    top: document.querySelector('#graph-box').scrollTop,
    focus: !!document.activeElement.closest('#history'),
  }));
const bar = () => p.innerText('.sl-keys');
const home = (s) => !s.open && !s.hash && s.surf === 'commits' && s.win === 'diff' && s.top === 0 && s.focus;
const press = async (k) => {
  await p.keyboard.press(k);
  await sleep(500);
};
const go = async (name, q, pre = [], want) => {
  await p.goto('about:blank');
  await p.goto(url(q));
  await sleep(1300);
  for (const k of pre) await press(k);
  const b = await bar();
  if (want) ok(name + ' bar', b.includes(want), b);
  await x.shot('home-' + name);
  await press('~');
  await sleep(500);
  const s = await st();
  ok('~ from ' + name, home(s), JSON.stringify(s));
};
await go('commits', '', ['Shift+G'], 'artifacts');
await go('structure', '&view=structure', ['j'], 'read all');
await go('code', '&mode=worktree&file=src/a.js', ['j'], 'next file');
await go('tree', '&mode=worktree&file=src/a.js', ['Control+h'], 'filter');
await go('visual', '&mode=worktree&file=src/a.js', ['j', 'j', 'v'], 'cancel');
await go('threads', '&mode=worktree&file=src/a.js', ['t', 'Control+l'], '');
await go('reader', '&view=structure#artifact=n.md', [], 'copy link');
await go('reader2', '&mode=worktree&file=src/a.js', ['Shift+A'], 'copy link');
await press('j');
ok('j works after home', (await st()).focus);
await press('h');
ok('bar follows', (await bar()).length > 0);
await p.goto('about:blank');
await p.goto(url('&view=structure#artifact=n.md'));
await sleep(1200);
const g = await p.evaluate(() => {
  const r = document.querySelector('#reader').getBoundingClientRect(),
    s = document.querySelector('#statusline').getBoundingClientRect();
  return [r.bottom, s.top];
});
ok('bar under the page', Math.abs(g[0] - g[1]) < 1, g);
await p.click('#top .brand');
await sleep(900);
ok('logo', home(await st()), JSON.stringify(await st()));
await p.setViewportSize({ width: 390, height: 800 });
await sleep(300);
ok('phone fits', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
x.done();
