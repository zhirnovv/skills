import { up, ok, sleep } from './lib.mjs';
const CTX = JSON.stringify({
  title: 'Big branch',
  summary: 'Does things.',
  attention: [
    { title: 'Watch b', text: 'x.', code: 'src/b.js#b30' },
    { title: 'Look at a', text: 'x.', code: 'src/a.js#a40' },
  ],
  added: Array.from({ length: 4 }, (_, i) => ({ title: 'Part ' + i, text: 'Long text here.', code: 'src/c.js#c' + i })),
});
const x = await up(({ w }) => w('project/context.json', CTX));
const { p, url, L, w } = x;
p.setDefaultTimeout(6000);
const chip = () => p.evaluate(() => document.querySelector('.cb-from')?.innerText.replace(/\s+/g, ' ').trim() ?? null);
const st = () => p.evaluate(() => [deck.S.surface, deck.S.mode, deck.S.focus].join(' '));
const is = async (n, want, c) => {
  const s = await st(),
    h = await chip();
  ok(n, (s === want || (want.startsWith('structure') && s.startsWith(want))) && (c === undefined || h === c), s + ' | ' + h);
};
const shot = (n) => x.shot('trail-' + n);
await p.setViewportSize({ width: 1500, height: 520 });
await p.goto(url());
await sleep(1500);
await p.evaluate(() => {
  document.querySelector('#graph-box').scrollTop = 120;
});
const top = () => p.evaluate(() => document.querySelector('#graph-box').scrollTop);
const was = await top();
ok('page scrolls', was > 50, was);
await p
  .locator('#overview .to-code')
  .first()
  .evaluate((e) => e.click());
await sleep(1500);
await is('overview link', 'code worktree src/b.js', 'Overview Watch b');
await shot(1);
await p.reload();
await sleep(1700);
await is('survives a reload', 'code worktree src/b.js', 'Overview Watch b');
await p.click('.cb-from');
await sleep(900);
await is('back to the overview', 'commits worktree ');
await p.goForward();
await sleep(900);
await is('forward again', 'code worktree src/b.js', 'Overview Watch b');
await p.keyboard.press('Escape');
await sleep(800);
await is('Escape goes there too', 'commits worktree ');
await p.evaluate(() => {
  document.querySelector('#graph-box').scrollTop = 120;
});
await p
  .locator('#overview .to-code')
  .first()
  .evaluate((e) => e.click());
await sleep(900);
await p.click('.cb-from');
await sleep(900);
ok('same place on the page', (await top()) === was, await top());
await p
  .locator('#overview .to-code')
  .first()
  .evaluate((e) => e.click());
await sleep(1000);
await p.click('#tree button[data-k="f:src/a.js"]');
await sleep(700);
await is('next file: the last one', 'code worktree src/a.js', 'b.js');
await shot(2);
await p.keyboard.press('Escape');
await sleep(700);
await is('Escape between files: up', 'structure worktree ', null);
await p.click('.st-row[data-path="src/c.js"] .st-path');
await sleep(900);
await is('plain step down: just the path', 'code worktree src/c.js', null);
const n = await p.evaluate(() => history.length);
await p.click('.cb-up:not(.cb-top)');
await sleep(700);
await is('path goes up', 'structure worktree ', null);
ok('by going back', (await p.evaluate(() => history.length)) === n);
await p.click('.cb-top');
await sleep(700);
await is('to the top', 'commits worktree ');
await p.click('.gnode:has-text("edit b")');
await sleep(1300);
await is('a commit', 'structure commits ', null);
await p.click('.cb-step[aria-label="Older commit"]');
await sleep(1500);
await is('older commit: names the last', 'structure commits ', 'edit b');
await shot(3);
await p.keyboard.press('Escape');
await sleep(700);
await is('Escape: commits', 'commits commits ');
// a comment, opened from elsewhere
await p.goto(url('&mode=worktree&file=src/a.js'));
await sleep(1600);
ok('opened by link: just the path', (await chip()) === null);
await p.keyboard.press('j');
await p.keyboard.press('j');
await p.keyboard.press('c');
await sleep(500);
await p.keyboard.type('Why?');
await p.keyboard.press('Control+Enter');
await sleep(1200);
const id = await p.evaluate(() => deck.S.threads[0].id);
await p.click('#tree button[data-k="f:src/c.js"]');
await sleep(700);
await p.evaluate((t) => deck.openThread(t), id);
await sleep(1000);
await is('comment from another file', 'code worktree src/a.js', 'c.js ' + id);
await p.click('.cb-top');
await sleep(700);
await p.evaluate(() => deck.openThread(null));
const m = await p.evaluate(() => history.length);
await p.evaluate((t) => deck.openThread(t), id);
await sleep(1500);
await is('comment from the branch', 'code worktree src/a.js', 'Overview ' + id);
ok('one entry', (await p.evaluate(() => history.length)) === m + 1);
w('src/a.js', L('a').replace('a7 = 7', 'a7 = 70'));
await p.evaluate(() => deck.loadDiff());
await sleep(1000);
await is('stays after an edit', 'code worktree src/a.js', 'Overview ' + id);
await p.goBack();
await sleep(700);
await is('one Back', 'commits worktree ');
await p.keyboard.press(' ');
await p.keyboard.press('a');
await sleep(800);
await p.click('#go-code');
await sleep(700);
await is('artifacts and back', 'commits worktree ');
await p.setViewportSize({ width: 390, height: 800 });
await p
  .locator('#overview .to-code')
  .first()
  .evaluate((e) => e.click());
await sleep(1300);
ok('phone fits', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
await shot(4);
x.done();
