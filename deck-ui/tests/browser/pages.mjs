// Overview -> page -> code, and back the same way.
import { up, ok, sleep } from './lib.mjs';
const x = await up(({ w }) => {
  const at = (title, more) => ({ title, text: 'About it.', ...more });
  w('project/context.json', JSON.stringify({ title: 'Branch', summary: 'Does things.',
    attention: [at('Your choice', { page: 'big-choice.md' }), at('Look here', { code: 'src/b.js#b30' })] }));
  w('project/materials/big-choice.md', '# Big choice\n\n' + 'Text.\n\n'.repeat(80) + 'See [the queue](../../src/a.js#a40), [plain](../../src/b.js) or [lost](../../src/nope.js).\n');
  w('project/materials/map.html', '<!doctype html><title>Map</title><a id=code href="../../src/a.js#a40">a40</a> <a id=odd href="../context.json">x</a>');
});
const { p, url } = x;
p.setDefaultTimeout(6000);
const st = () => p.evaluate(() => ({ s: deck.S.surface, f: deck.S.focus, open: document.querySelector('#reader').open, title: document.querySelector('#reader-title').textContent, y: document.querySelector('#reader-body').scrollTop }));
const from = () => p.$eval('.cb-from', (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
const line = () => p.evaluate(async () => (await import('/keys/cursor.js')).curRow()?.line);
const until = async (name, fn) => {
  let v;
  for (let i = 0; i < 40; i++) { v = await fn(); if (v === true) break; await sleep(100); }
  ok(name, v === true, JSON.stringify([v, await st(), await from()]));
};
await p.goto(url());
await p.waitForSelector('#overview .to-page');
ok('named, not a filename', (await p.innerText('#overview .to-page')).trim() === 'Big choice');
await p.click('#overview .to-page');
await until('card opens its page', async () => { const s = await st(); return s.open && s.title === 'Big choice'; });
await p.click('#reader-body a:has-text("the queue")');
await until('page opens the code', async () => { const s = await st(); return !s.open && s.s === 'code' && s.f === 'src/a.js'; });
await until('on the named line', async () => (await line()) === 41);
await until('path names the page', async () => /Big choice.*the queue/.test(await from()));
ok('address is the code', /file=src(%2F|\/)a\.js/.test(p.url()) && !p.url().includes('#artifact'), p.url());
await p.keyboard.press('h');
await until('h returns to the page, where you were', async () => { const s = await st(); return s.open && s.title === 'Big choice' && s.y > 500; });
await p.keyboard.press('h');
await until('h again returns to the overview', async () => { const s = await st(); return !s.open && s.s === 'commits'; });
// Again, with that code already underneath.
await p.click('#overview a:has-text("b30")');
await until('card opens code', async () => (await st()).f === 'src/b.js');
await p.keyboard.press('Shift+A');
await until('artifacts over code', async () => (await st()).open);
await p.click('#reader-body a:has-text("the queue")');
await until('another file from there', async () => { const s = await st(); return !s.open && s.f === 'src/a.js' && p.url().includes('a.js'); });
await p.keyboard.press('Escape');
await until('Escape returns too', async () => (await st()).open);
await p.keyboard.press('Shift+A');
await until('back on the code under it', async () => { const s = await st(); return !s.open && s.f === 'src/b.js'; });
// A page of its own may link to code as well.
await p.goto(url('#artifact=map.html'));
await p.waitForSelector('#reader-body iframe');
await sleep(500);
const fr = () => p.frames().find((f) => f !== p.mainFrame());
await fr().click('#odd');
await sleep(300);
ok('files that are not code stay put', (await st()).open);
await fr().click('#code');
await until('diagram opens the code', async () => { const s = await st(); return !s.open && s.f === 'src/a.js'; });
await until('path names the diagram', async () => /Map.*a40/.test(await from()));
x.done();
