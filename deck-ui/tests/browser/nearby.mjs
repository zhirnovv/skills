import { up, ok, sleep } from './lib.mjs';
const x = await up(({ g, w }) => {
  w('src/d.js', '1\n');
  g('add', 'src/d.js');
  g('commit', '-qm', 'Add a very long commit subject that can not possibly fit in the sidebar at all');
});
const { p, url, g } = x;
p.setDefaultTimeout(5000);
const rows = () =>
  p.evaluate(() =>
    [...document.querySelectorAll('#nearby .nb-row')].map((e) => (e.ariaCurrent ? '>' : '') + e.innerText.slice(0, 14)).join('|'),
  );
const is = async (n, w) => {
  const r = await rows();
  ok(n, r === w, r);
};
await p.goto(url('&mode=worktree&file=src/a.js'));
await sleep(1500);
await is('all changes', '>All changes|Uncommitted ch|Add a very lon');
await x.shot('n1');
await p.click('.nb-row:nth-child(3)');
await sleep(1000);
await is('a commit between', 'Uncommitted ch|>Add a very lon|edit b');
ok('still code', (await p.evaluate(() => deck.S.surface)) === 'code');
await x.shot('n2');
await p.keyboard.press('Shift+J');
await sleep(900);
await is('J: down', 'Add a very lon|>edit b|edit a');
await p.keyboard.press('Shift+J');
await sleep(900);
await is('the oldest', 'Add a very lon|edit b|>edit a');
await p.focus('.nb-row:nth-child(2)');
await p.keyboard.press('Enter');
await sleep(900);
await is('Enter picks', 'Add a very lon|>edit b|edit a');
await p.keyboard.press('Shift+K');
await sleep(800);
await p.keyboard.press('Shift+K');
await sleep(900);
await is('the newest', 'All changes|>Uncommitted ch|Add a very lon');
await p.click('.nb-row:first-child');
await sleep(900);
await is('back to all', '>All changes|Uncommitted ch|Add a very lon');
const tip = () =>
  p.evaluate(() =>
    [...document.querySelectorAll('#deck-tip')]
      .filter((e) => e.offsetWidth)
      .map((e) => e.innerText)
      .join(),
  );
await p.mouse.move(800, 500);
await sleep(300);
await p.hover('.nb-row:nth-child(2)');
await sleep(900);
ok('no tip when it fits', !/Uncommitted/.test(await tip()), await tip());
await p.mouse.move(800, 500);
await sleep(300);
await p.hover('.nb-row:nth-child(3)');
await sleep(900);
ok('tip when cut', /sidebar at all/.test(await tip()), await tip());
ok(
  'fits',
  await p.evaluate(() => {
    const l = document.querySelector('#left').getBoundingClientRect();
    return [...document.querySelectorAll('.nb-row')].every((e) => e.getBoundingClientRect().right <= l.right);
  }),
);
await p.emulateMedia({ colorScheme: 'dark' });
await sleep(300);
await x.shot('n3');
await p.setViewportSize({ width: 390, height: 800 });
await sleep(500);
ok('not on a phone', !(await p.isVisible('#nearby')));
x.done();
