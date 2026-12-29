// A proof: from the overview to its pictures, recording and output, and an
// exported copy that shows the same with no server.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { up, ok, sleep, deckBin } from './lib.mjs';
let shots;
const x = await up(({ w, D, T }) => {
  w('project/context.json', JSON.stringify({ title: 'Branch', summary: 'Does things.',
    added: [{ title: 'Queue', text: 'One at a time.', code: 'src/a.js#a40', proof: 'queue.md' }] }));
  shots = D + '/project/materials/media';
  fs.mkdirSync(shots, { recursive: true });
  w('project/materials/queue.md', '<!-- deck-kind: proof -->\n# Queue holds\n\n| Before | After |\n| --- | --- |\n| ![Red](media/red.png) | ![Blue](media/blue.png) |\n\n![Clip](media/clip.webm)\n\n![Lost](media/lost.png)\n\n![Web](https://example.com/spy.png)\n\n```before\nsame\nlost: 1\n```\n\n```after\nsame\nlost: 0\n```\n');
});
const { p, b, url, T, D, env } = x;
p.setDefaultTimeout(6000);
// Real pictures and a real recording, made by the browser under test.
for (const [color, height] of [['red', 400], ['blue', 400], ['tall', 900]]) {
  const q = await b.newPage({ viewport: { width: 600, height } });
  await q.setContent(`<body style="background:${color === 'tall' ? 'green' : color}">`);
  await q.screenshot({ path: `${shots}/${color}.png` });
  await q.close();
}
const clip = await p.evaluate(async () => {
  const c = Object.assign(document.createElement('canvas'), { width: 64, height: 64 }), g = c.getContext('2d');
  const r = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' }), parts = [];
  r.ondataavailable = (e) => parts.push(e.data);
  r.start();
  for (let i = 0; i < 12; i++) { g.fillStyle = i % 2 ? 'red' : 'blue'; g.fillRect(0, 0, 64, 64); await new Promise((d) => setTimeout(d, 50)); }
  await new Promise((d) => { r.onstop = d; r.stop(); });
  return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
});
fs.writeFileSync(shots + '/clip.webm', Buffer.from(clip));

const w2 = (name, text) => fs.writeFileSync(D + '/project/materials/' + name, text);
const asked = [];
p.on('request', (r) => asked.push(r.url()));
await p.goto(url());
await p.click('#overview .to-page');
await p.waitForSelector('#reader-body deck-output');
await p.waitForFunction(() => document.querySelector('deck-compare').imgs.every((i) => i.naturalWidth) && document.querySelector('#reader-body video').readyState > 0);
ok('a missing file is named', (await p.innerText('.doc-missing')).includes('media/lost.png'));
ok('pictures on the web stay links', !asked.some((u) => u.includes('example.com')) && (await p.locator('#reader-body a[href="https://example.com/spy.png"]').count()) === 1);
ok('only what differs is marked', (await p.locator('#reader-body mark').allTextContents()).join() === 'lost: 1,lost: 0');
ok('the recording plays', await p.evaluate(async () => { const v = document.querySelector('#reader-body video'); await v.play(); await new Promise((d) => setTimeout(d, 300)); return v.currentTime > 0; }));
await x.shot('proof');
// Which picture is under a point, a quarter and three quarters across.
const seen = () => p.evaluate(() => {
  const c = document.querySelector('deck-compare'), at = parseFloat(getComputedStyle(c.stage).getPropertyValue('--at'));
  return [25, 75].map((x) => (x < at ? 'red' : 'blue')).join();
});
const box = () => p.locator('deck-compare .stage').boundingBox();
ok('starts half and half', (await seen()) === 'red,blue' && (await p.locator('deck-compare .stage.slide').count()) === 1);
let r = await box();
await p.mouse.move(r.x + r.width / 2, r.y + 100);
await p.mouse.down();
await p.mouse.move(r.x + r.width * 0.9, r.y + 120, { steps: 5 });
await p.mouse.up();
ok('dragging uncovers the before', (await seen()) === 'red,red');
const pixel = await p.screenshot({ clip: { x: r.x + r.width * 0.75, y: r.y + r.height / 2, width: 1, height: 1 } });
const color = await p.evaluate(async (b64) => { const i = new Image(); i.src = 'data:image/png;base64,' + b64; await i.decode(); const g = new OffscreenCanvas(1, 1).getContext('2d'); g.drawImage(i, 0, 0); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3).join(); }, pixel.toString('base64'));
ok('and it is really drawn', color === '255,0,0', color);
await p.keyboard.press('Space');
ok('Space flips', (await seen()) === 'blue,blue');
await p.keyboard.press('ArrowRight');
ok('arrows move the line, not the page', (await p.evaluate(() => +document.querySelector('deck-compare').range.value)) === 1);
await p.click('deck-compare >> text=Side by side');
ok('side by side', await p.evaluate(() => { const [a, c] = document.querySelector('deck-compare').imgs.map((i) => i.getBoundingClientRect()); return a.top === c.top && a.right < c.left && a.width > 300; }));
await p.click('deck-compare >> text=Drag');
await p.click('deck-compare >> text=Full size');
r = await box();
ok('full size', r.height > 700, JSON.stringify(r));
await x.shot('proof-full');
await p.keyboard.press('Escape');
await sleep(100);
ok('Escape closes only the picture', (await box()).height < 700 && (await p.evaluate(() => document.querySelector('#reader').open)));
await p.setViewportSize({ width: 390, height: 800 });
ok('fits a phone', await p.evaluate(() => document.querySelector('#reader-body').scrollWidth <= innerWidth));

const page = T + '/queue.html';
fs.writeFileSync(page, Buffer.from(await (await fetch(x.B + 'api/artifacts/export?format=html&name=queue.md&wt=' + encodeURIComponent(D))).arrayBuffer()));
const out = await b.newPage();
await out.goto('file://' + page);
await out.waitForFunction(() => document.querySelector('deck-compare')?.imgs.every((i) => i.naturalWidth) && document.querySelector('video').readyState > 0);
ok('the export shows it all', (await out.locator('mark').count()) === 2 && (await out.locator('.doc-missing').count()) === 1);

// Markdown with HTML mixed in, and a page that is all HTML: sandboxed in
// Deck, then exported.
const odd = '<deck-compare id=odd before="media/red.png" after="media/tall.png"></deck-compare><deck-output labels="Old, New"><pre>same\n\na</pre><pre>same\n\nb</pre></deck-output>';
const compare = '<deck-compare before="media/red.png" after="media/blue.png"></deck-compare>';
w2('mixed.md', `# Mixed\n\nRun <name> or a < b, with <kbd>j</kbd> and \`<b>code</b>\`.\n\n${compare}\n\n${odd}\n\n![Clip](media/clip.webm)\n\n<style>.box { color: rgb(1, 2, 3) }</style>\n<div class="box">\n\n- **bold** item\n\n<a id="page" href="own.html">own</a>\n\n</div>\n\n<script>\nwindow.ran = true;\n\ntry { window.reached = !!parent.document.body; } catch { window.reached = false; }\n</script>\n\n${'More.\n\n'.repeat(60)}See [a40](../../src/a.js#a40).\n`);
w2('own.html', '<!doctype html><title>Own</title>' + compare + odd + '<video src="media/clip.webm"></video>');
await p.setViewportSize({ width: 1500, height: 900 });
for (const name of ['own.html', 'mixed.md']) {
await p.goto(url('#artifact=' + name));
await p.reload();
const file = T + '/out-' + name + '.html';
fs.writeFileSync(file, Buffer.from(await (await fetch(x.B + 'api/artifacts/export?format=html&name=' + name + '&wt=' + encodeURIComponent(D))).arrayBuffer()));
await out.goto('file://' + file);
for (const [where, q] of [['in Deck', p], ['exported', out]]) {
  await q.waitForSelector('iframe');
  const f = await (await q.$('iframe')).contentFrame();
  await f.waitForFunction(() => [...document.querySelectorAll('deck-compare')].every((c) => c.imgs?.every((i) => i.naturalWidth)) && document.querySelector('video').readyState > 0);
  ok(name + ' has them too, ' + where, (await f.locator('mark').allTextContents()).join() === 'a,b' && (await f.locator('.stage.slide').count()) === 1);
  ok('pictures of another shape stay apart, ' + name + ' ' + where, (await f.locator('#odd .stage.side').count()) === 1);
  if (name !== 'mixed.md') continue;
  ok('Markdown and HTML run together, ' + where, await f.evaluate(() => getComputedStyle(document.querySelector('.box li strong')).color === 'rgb(1, 2, 3)' && document.querySelector('h4.md-h1').textContent === 'Mixed'));
  ok('only real tags are HTML, ' + where, (await f.locator('p').first().innerText()) === 'Run <name> or a < b, with j and <b>code</b>.', await f.locator('p').first().innerText());
  ok('its script runs, shut in, ' + where, await f.evaluate(() => window.ran === true && window.reached === false));
}
}
const inner = async () => (await p.$('#reader-body iframe')).contentFrame();
await (await inner()).locator('a[href*="a40"]').click();
await p.waitForFunction(() => !document.querySelector('#reader').open && deck.S.focus === 'src/a.js');
ok('a mixed page links to code', true);
await p.keyboard.press('h');
await p.waitForSelector('#reader-body iframe');
await sleep(500);
ok('and back returns to the same spot', (await (await inner()).evaluate(() => scrollY)) > 500);
await (await inner()).locator('#page').click();
await p.waitForFunction(() => document.querySelector('#reader-title').textContent === 'Own');
ok('its own links reach other pages', true);
ok('deck lists the proof', execFileSync(deckBin, ['--wt', D], { env }).toString().includes('(proof: queue.md)'));
x.done();
