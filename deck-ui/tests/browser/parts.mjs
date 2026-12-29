// Diagrams, maps, annotated source and traces inside a Markdown page, and as
// pages of their own.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { up, ok, sleep, deckBin } from './lib.mjs';
const example = (kind) => JSON.parse(execFileSync(deckBin, ['artifact', kind]).toString());
const data = Object.fromEntries(['diagram', 'map', 'source', 'trace'].map((k) => [k, example(k)]));
data.diagram.columns[0][0].href = '../../src/a.js#a40';
data.diagram.columns[2][0].href = 'other.md';
const put = (kind) => `<deck-${kind}>\n<script type="application/json">\n${JSON.stringify(data[kind], null, 2).replaceAll('</', '<\\/')}\n</script>\n</deck-${kind}>`;
const x = await up(({ w }) => {
  w('project/materials/all.md', `# All four\n\nBefore.\n\n${Object.keys(data).map(put).join('\n\nBetween, in **bold**.\n\n')}\n\n<deck-trace><script type="application/json">{"cases": 3}</script></deck-trace>\n\n${'More.\n\n'.repeat(40)}`);
  w('project/materials/other.md', '# Other\n');
});
const { p, url, D, T } = x;
execFileSync(deckBin, ['artifact', 'diagram', 'whole', '--wt', D], { input: JSON.stringify(data.diagram), env: x.env });
p.setDefaultTimeout(6000);
const title = () => p.innerText('#reader-title');
const inner = async () => (await p.waitForSelector('#reader-body iframe')).contentFrame();

await p.goto(url('#artifact=all.md'));
const file = T + '/all.html';
await inner();
fs.writeFileSync(file, Buffer.from(await (await fetch(x.B + 'api/artifacts/export?format=html&name=all.md&wt=' + encodeURIComponent(D))).arrayBuffer()));
const out = await p.context().newPage();
await out.goto('file://' + file);
for (const [where, page] of [['in Deck', p], ['exported', out]]) {
  const f = await (await page.waitForSelector('iframe')).contentFrame();
  await f.locator('deck-diagram .node').first().waitFor();
  ok('Markdown runs between them, ' + where, (await f.evaluate(() => document.querySelectorAll('p strong').length)) === 3, await f.evaluate(() => document.querySelectorAll('p strong').length));
  await f.locator('deck-diagram .node', { hasText: 'Order store' }).click();
  ok('diagram: a box explains itself, ' + where, (await f.locator('deck-diagram #info h2').innerText()) === 'Order store');
  await f.locator('deck-diagram .node', { hasText: 'Checkout' }).click();
  await f.locator('deck-diagram .explore').click();
  ok('diagram: goes a level in, ' + where, (await f.locator('deck-diagram h1').innerText()) === 'Inside checkout');
  await page.keyboard.press('Escape');
  await sleep(100);
  ok('diagram: Escape comes back out, ' + where, (await f.locator('deck-diagram h1').innerText()) === 'Order delivery');
  await f.locator('deck-map #fileView').click();
  await page.keyboard.type('jk');
  ok('map: its search takes letters, ' + where, (await f.locator('deck-map #search').inputValue()) === 'jk');
  await page.keyboard.press('Escape');
  await f.locator('deck-source .step').nth(1).click();
  ok('source: a step lights its lines, ' + where, (await f.locator('deck-source .ln.hl').count()) > 0);
  await f.locator('deck-source .ln[data-n="33"] code').click();
  ok('source: a line finds its step, ' + where, (await f.locator('deck-source .step[aria-pressed=true]').innerText()).includes('Email with retry'));
  await page.keyboard.press('Tab');
  await f.locator('deck-source .step').nth(3).focus();
  await page.keyboard.press('ArrowDown');
  ok('source: arrows move between steps, ' + where, (await f.locator('deck-source .step[aria-pressed=true]').innerText()).includes('Give up'));
  await f.locator('deck-trace button').nth(1).click();
  ok('trace: another case, ' + where, (await f.locator('deck-trace #outcome').first().innerText()).includes('receipt'));
  ok('bad data says so, ' + where, (await f.locator('deck-trace').last().locator('p').innerText()).includes("This trace can't be shown"));
  ok('nothing is wider than the page, ' + where, await f.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
await out.close();

let f = await inner();
await f.locator('deck-trace button').first().press('ArrowDown');
ok('typing in the page left it open', (await title()) === 'All four');
await f.locator('deck-diagram .node', { hasText: 'Order store' }).click();
await f.locator('deck-diagram .artifact-ref').click();
await p.waitForFunction(() => document.querySelector('#reader-title').textContent === 'Other');
ok('a box links to another page', true);
await p.goBack();
f = await inner();
await f.locator('deck-diagram .node', { hasText: 'Storefront' }).click();
await f.locator('deck-diagram .artifact-ref').click();
await p.waitForFunction(() => !document.querySelector('#reader').open && deck.S.focus === 'src/a.js');
ok('a box links to code', true);

// Code much longer than its notes: still two equal panes, and a step scrolls
// its lines into view without moving the page.
const long = { title: 'Long', file: 'long.py', code: Array.from({ length: 300 }, (_, i) => `line_${i + 1} = ${i}`).join('\n'),
  steps: [{ from: 1, to: 2, title: 'First' }, { from: 250, to: 252, title: 'Far' }] };
execFileSync(deckBin, ['artifact', 'source', 'long', '--wt', D], { input: JSON.stringify(long), env: x.env });
await p.goto(url('#artifact=long.html'));
f = await inner();
for (const width of [1500, 1100]) {
  await p.setViewportSize({ width, height: 900 });
  await sleep(200);
  const [a, b] = await f.locator('deck-source .pane').evaluateAll((all) => all.map((e) => e.getBoundingClientRect().toJSON()));
  ok('code and steps are the same size at ' + width, Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1 && a.y === b.y && a.height < 900, JSON.stringify([a, b]));
}
await f.locator('deck-source .step').nth(1).click();
await sleep(900);
ok('a step brings its lines into view', await f.locator('deck-source .ln[data-n="251"]').evaluate((e) => {
  const line = e.getBoundingClientRect(), pane = e.closest('.scroll').getBoundingClientRect();
  return line.top >= pane.top && line.bottom <= pane.bottom && scrollY === 0;
}));

await p.goto(url('#artifact=whole.html'));
f = await inner();
await f.locator('.node[aria-pressed=true]').waitFor();
const chosen = () => f.locator('#info h2').innerText();
const was = await chosen();
await sleep(300);
await p.keyboard.press('ArrowDown');
await sleep(200);
ok('a whole diagram has the arrow keys at once', (await chosen()) !== was, was);
x.done();
