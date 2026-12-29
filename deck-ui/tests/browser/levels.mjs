import { up, ok, sleep } from './lib.mjs';
import fs from 'fs';
const x = await up(({ w, g }) => {
  w('lib/deep/x.js', 'export function one() {\n  return 1;\n}\n');
  w('top.js', 'const t = 1;\n');
  g('add', '-A');
  g('commit', '-qm', 'add lib');
  g('notes', '--ref=deck', 'add', '-m', 'Because **reasons**.', 'HEAD');
});
const { p, url, D } = x;
p.setDefaultTimeout(6000);
const shot = (n) => x.shot('levels-' + n);
const st = () =>
  p.evaluate(() => ({
    s: deck.S.surface,
    f: deck.S.focus,
    q: new URLSearchParams(location.search).get('file'),
    m: deck.S.mode,
    vis: [...document.querySelectorAll('.file')].filter((e) => e.offsetHeight).map((e) => e.dataset.path),
    here: document.querySelector('.cb-here')?.textContent,
    left: document.querySelector('#left').offsetWidth > 0,
    tab: deck.S.tab,
  }));
const J_ = JSON.stringify;
const eq = (n, s, o) =>
  ok(
    n,
    Object.entries(o).every(([k, v]) => J_(s[k]) === J_(v)),
    J_(s),
  );
await p.goto(url());
await sleep(1500);
await shot(1);
await p.keyboard.press('k');
await p.keyboard.press('k');
await p.click('#history-branch');
await sleep(1000);
eq('All changes opens files', await st(), { s: 'structure', m: 'worktree', left: false });
await shot(2);
await p.click('.st-row[data-path="src/a.js"] .st-path');
await sleep(1500);
eq('file opens alone', await st(), { s: 'code', f: 'src/a.js', q: 'src/a.js', vis: ['src/a.js'], left: true, here: 'src/a.js' });
await shot(3);
await p.keyboard.press(']');
await p.keyboard.press('f');
await sleep(700);
eq(']f next file', await st(), { f: 'src/b.js', vis: ['src/b.js'] });
await p.keyboard.press('x');
await sleep(900);
eq('x goes on', await st(), { vis: ['src/c.js'] });
ok('b marked', await p.evaluate(() => deck.S.byPath.get('src/b.js').viewed));
await p.click('#tree button[data-k="d:src"] .tdname');
await sleep(700);
eq('folder: its files', await st(), { f: 'src/', here: 'src/' });
ok('folder files', (await st()).vis.every((v) => v.startsWith('src/')) && (await st()).vis.length >= 2, J_(await st()));
await shot(4);
await p.click('#tree-all');
await sleep(700);
ok('all files', (await st()).vis.length >= 4 && (await st()).f === '', J_(await st()));
await p.click('#tree button[data-k="f:lib/deep/x.js"]');
await sleep(800);
await p.click('#file-tabs button:has-text("Source")');
await sleep(500);
ok('Source', (await p.textContent('#file-view')).includes('return 1'));
eq('diff hidden', await st(), { tab: 'Source', vis: [] });
await shot(5);
await p.click('#file-tabs button:has-text("Outline")');
await sleep(400);
ok('Outline', (await p.textContent('#file-view')).includes('function one'));
await p.click('#file-tabs button:has-text("Diff")');
await sleep(300);
eq('Diff back', await st(), { tab: '', vis: ['lib/deep/x.js'] });
await p.reload();
await sleep(1800);
eq('reload keeps the file', await st(), { s: 'code', f: 'lib/deep/x.js', vis: ['lib/deep/x.js'] });
await p.keyboard.press('Escape');
await sleep(500);
eq('Escape: files', await st(), { s: 'structure' });
ok('row kept', (await p.evaluate(() => deck.S.structurePath)) === 'lib/deep/x.js');
await p.keyboard.press('Escape');
await sleep(500);
eq('Escape: commits', await st(), { s: 'commits' });
await p.goBack();
await sleep(700);
eq('Back: files', await st(), { s: 'structure' });
await p.goBack();
await sleep(700);
eq('Back: file', await st(), { s: 'code', f: 'lib/deep/x.js', vis: ['lib/deep/x.js'] });
await p.goBack();
await sleep(700);
eq('Back: all', await st(), { s: 'code', f: '' });
await p.click('.cb-top');
await sleep(500);
await p.click('.gnode:has-text("add lib")');
await sleep(1300);
ok('reason shown', (await p.textContent('.cb-why')).includes('Because reasons'));
await shot(6);
await p.click('.st-row[data-path="lib/deep/x.js"] .st-path');
await sleep(1300);
await p.click('.cb-step[aria-label="Older commit"]');
await sleep(1600);
eq('older commit: its files', await st(), { f: '', q: null, vis: ['src/b.js'] });
ok('path names it', (await p.textContent('.cb-path')).includes('edit b'));
await p.keyboard.press('s');
await p.keyboard.press('s');
await sleep(1200);
await p.click('#view-toggle');
await sleep(200);
await p.click('[data-scope=all]');
await sleep(900);
await p.keyboard.press('Escape');
await sleep(200);
await p.click('.st-row[data-path="src/a.js"] .st-path');
await sleep(1200);
eq('unchanged file: source', await st(), { s: 'code', f: 'src/a.js', tab: 'Source' });
ok('its text', (await p.textContent('#file-view')).includes('a20 = 2000'));
await p.reload();
await sleep(1500);
ok('reload too', (await p.textContent('#file-view')).includes('a20'), J_(await st()));
// a comment in one-file view, then its thread from elsewhere
await p.goto(url('&mode=worktree&file=src/a.js'));
await sleep(1600);
await p.keyboard.press('j');
await p.keyboard.press('j');
await p.keyboard.press('c');
await sleep(500);
await p.keyboard.type('Why?');
await p.keyboard.press('Control+Enter');
await sleep(1200);
ok('comment made', (await p.evaluate(() => deck.S.threads.length)) === 1);
await p.click('#tree button[data-k="f:src/c.js"]');
await sleep(700);
await p.keyboard.press('Control+l');
await p.keyboard.press('n');
await sleep(900);
eq('thread jump opens its file', await st(), { f: 'src/a.js', vis: ['src/a.js'] });
await p.setViewportSize({ width: 390, height: 800 });
await p.goto(url());
await sleep(1300);
await shot('p1');
await p.click('#history-branch');
await sleep(900);
await shot('p2');
await p.click('.st-row[data-path="src/a.js"] .st-path');
await sleep(1300);
await shot('p3');
ok('phone fits', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
x.done();
