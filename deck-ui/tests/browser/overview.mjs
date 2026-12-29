import { up, ok, sleep } from './lib.mjs';
import fs from 'fs';
const it = (title, code, uses) => ({ title, text: 'About ' + title + '.', code, ...(uses ? { uses } : {}) });
const CTX = JSON.stringify({
  title: 'Big branch',
  summary: 'Does things.',
  added: [
    it('Forty', 'src/a.js#a40', [it('Five', 'src/a.js#a5')]),
    it('Ignore', '.gitignore'),
    it('Gone', 'src/a.js#gone'),
    it('Lost', 'src/nope.js'),
  ],
  attention: [it('Watch b', 'src/b.js#b30'), { title: 'No link', text: 'Just so.' }],
  next: ['More.'],
  keep: ['Small.'],
});
const x = await up(({ w, g, D }) => {
  g('notes', '--ref=deck', 'add', '-m', 'Because **reasons**.\n\nMore.', 'HEAD');
  w('project/context.json', CTX);
  fs.utimesSync(D + '/project/context.json', 4e9, 4e9);
});
const { p, url, D, w, g } = x;
p.setDefaultTimeout(6000);
const J = JSON.stringify,
  st = () => p.evaluate(() => ({ s: deck.S.surface, f: deck.S.focus, m: deck.S.mode, tab: deck.S.tab }));
const eq = async (n, o) => {
  const s = await st();
  ok(
    n,
    Object.entries(o).every(([k, v]) => s[k] === v),
    J(s),
  );
};
const home = async () => {
  await p.evaluate(() => import('/structure.js').then((m) => m.setSurface('commits')));
  await sleep(400);
};
await p.goto(url());
await sleep(1500);
const t = () => p.innerText('#overview');
ok(
  'sections',
  /Big branch/.test(await t()) &&
    /Watch b/.test(await t()) &&
    /Next up\s+More\.\s+Needs your/.test(await t()) &&
    !/Must stay|Small/.test(await t()),
  await t(),
);
ok('fresh: no late line', !/newer/.test(await t()));
ok('opens at the top', (await p.evaluate(() => document.querySelector('#graph-box').scrollTop)) === 0);
ok(
  'reason in the timeline',
  (await p.innerText('#commits-list')).includes('Because reasons.') && !(await p.innerText('#commits-list')).includes('More.'),
);
ok('uses folded', !(await p.isVisible('#overview a:has-text("a5")')));
await p.click('button.ov-text');
ok('same link everywhere', (await p.locator('#overview .to-code').count()) === 6);
await p.click('#overview a:has-text("a40")');
await sleep(1800);
await eq('to the diff', { s: 'code', f: 'src/a.js', m: 'worktree', tab: '' });
ok(
  'on the line',
  (await p.innerText('#status, #statusline, .status').catch(() => '')) !== null &&
    (await p.evaluate(async () => {
      const { curRow } = await import('/keys/cursor.js');
      return curRow().kind === 'line' && curRow().line === 41;
    })),
);
await home();
ok('stays open', await p.isVisible('#overview a:has-text("a5")'));
await p.click('#overview a:has-text("a5")');
await sleep(1200);
await eq('left out of the diff: source', { f: 'src/a.js', tab: 'Source' });
ok('line marked', (await p.innerText('.fv-source .here')).includes('a5 ='));
await p.click('#tree button[data-k="f:src/b.js"]');
await sleep(700);
await eq('next file is back on Diff', { f: 'src/b.js', tab: '' });
await home();
await p.click('#overview a:has-text(".gitignore")');
await sleep(1000);
await eq('unchanged file', { f: '.gitignore', tab: 'Source' });
await home();
await p.click('#overview a:has-text("gone")');
await sleep(1000);
await eq('lost name: its file', { f: 'src/a.js' });
ok('says so', /no longer/.test(await p.innerText('body')));
await home();
await p.click('#overview a:has-text("nope.js")');
await sleep(1200);
await eq('lost file: stays here', { s: 'commits' });
ok('says so too', /isn't on this branch/.test(await p.innerText('body')));
await p.click('.gnode:has-text("edit b")');
await sleep(1200);
await p.click('.st-row[data-path="src/b.js"] .st-path');
await sleep(1300);
await home();
await p.click('#overview a:has-text("b30")');
await sleep(1600);
await eq('from a commit: whole branch', { f: 'src/b.js', m: 'worktree', tab: '' });
ok('its diff', (await p.evaluate(() => deck.S.diff.mode)) === 'worktree');
await p.goBack();
await sleep(700);
await eq('Back: overview', { s: 'commits' });
await home();
fs.utimesSync(D + '/project/context.json', 1e9, 1e9);
await p.evaluate(() => window.dispatchEvent(new Event('focus')));
await sleep(700);
ok('says it is behind', /2 commits are newer/.test(await t()), await t());
fs.unlinkSync(D + '/project/context.json');
await p.evaluate(() => window.dispatchEvent(new Event('focus')));
await sleep(700);
ok('no context: placeholders', /Ask your agent/.test(await t()));
w('project/context.json', JSON.stringify({ title: '', summary: '', attention: [], added: [], next: [], keep: [] }));
await p.evaluate(() => window.dispatchEvent(new Event('focus')));
await sleep(500);
ok('empty one: the same', /What this branch is/.test(await t()) && !/newer/.test(await t()));
await x.shot('blank');
w('project/context.json', '{"title":');
await p.evaluate(() => window.dispatchEvent(new Event('focus')));
await sleep(600);
ok('broken file says so', /can't be read/.test(await t()));
fs.unlinkSync(D + '/project/context.json');
w('project/CONTEXT.md', '# Old\n\n**Goal:** menus.\n\nMore.');
await p.evaluate(() => window.dispatchEvent(new Event('focus')));
await sleep(600);
ok(
  'older text opens it',
  /Goal: menus/.test(await t()) && /Read all of it/.test(await t()) && !/More/.test(await t()),
  await t(),
);
await p.click('.ov-more');
await sleep(800);
ok('and reads in full', (await p.innerText('#reader-body')).includes('More.'));
const land = async (q, n, o, line) => {
  await p.goto(url(q));
  await sleep(1900);
  await eq(n, o);
  if (line)
    ok(
      n + ': line',
      await p.evaluate(async (l) => {
        const { curRow } = await import('/keys/cursor.js');
        const r = curRow();
        return r?.kind === 'line' && r.line === l;
      }, line),
    );
};
await land('&mode=worktree&file=src/a.js&at=a40', 'link to a name', { s: 'code', f: 'src/a.js', tab: '' }, 41);
await land('&mode=worktree&file=src/a.js&at=a5', 'link outside the diff', { f: 'src/a.js', tab: 'Source' });
ok('marked', (await p.innerText('.fv-source .here')).includes('a5 ='));
await p.click('#tree button[data-k="f:src/b.js"]');
await sleep(700);
ok('used once', !(await p.evaluate(() => location.search)).includes('at='));
const sha = g('rev-parse', 'HEAD');
await land('&mode=commits&to=' + sha + '&view=structure', 'link to a commit', { s: 'structure', m: 'commits' });
await land(
  '&mode=commits&to=' + sha + '&file=src/b.js&at=b30',
  'link into a commit',
  { s: 'code', m: 'commits', f: 'src/b.js' },
  31,
);
x.done();
