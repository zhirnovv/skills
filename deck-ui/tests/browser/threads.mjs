// Pictures, diagrams and links in a review thread. They are drawn in Deck
// itself, so nothing a comment says may run.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { up, ok, sleep, deckBin } from './lib.mjs';
const x = await up(({ w }) => w('project/materials/why.md', '# Why\n'));
const { p, url, D, T } = x;
p.setDefaultTimeout(6000);
const deck = (args, input) => execFileSync(deckBin, [...args, '--wt', D], { input, env: x.env }).toString();
const example = (kind) => JSON.parse(execFileSync(deckBin, ['artifact', kind]).toString());
const put = (kind, data) => `<deck-${kind}>\n<script type="application/json">\n${JSON.stringify(data, null, 1).replaceAll('</', '<\\/')}\n</script>\n</deck-${kind}>`;
await p.goto('about:blank');
for (const color of ['red', 'blue']) {
  await p.setContent(`<body style="margin:0;background:${color}">`);
  await p.screenshot({ path: `${T}/${color}.png`, clip: { x: 0, y: 0, width: 600, height: 400 } });
}
const diagram = example('diagram');
diagram.columns[2][0].href = '../../src/b.js#b30';
diagram.columns[0][0].href = 'why.md';
const bad = '<img src=x onerror="window.owned=1">';
const evil = { file: bad, name: bad, signature: bad, job: bad, commit: bad, start: bad, code: bad, flags: [bad], steps: [{ from: bad, to: bad, title: bad, text: bad }],
  callers: [{ label: bad, kind: bad, n: bad }], out: [{ label: bad, kind: bad, n: '9' + bad }], why: [{ choice: bad, quote: bad, source: bad }, { choice: bad, guess: bad }],
  assumptions: [{ text: bad, by: bad }], edges: [bad + '<code>' + bad + '</code>'], open: [bad], ran: { cmd: bad, output: bad, claim: bad, verdict: bad }, next: bad };
const evilMap = { module: bad, commit: bad, method: bad, parts: [{ id: 'a', file: bad, role: bad, lines: bad, in: bad, churn: bad, marks: [bad], note: bad, why: bad, ref: bad, href: 'javascript:owned=1', code: bad, start: bad, symbols: [{ name: bad, ref: bad, in: bad, note: bad, mark: bad }] }], uses: [], callers: [], edges: [], summary: { does: bad, risk: bad, next: [bad] } };
const made = JSON.parse(deck(['comment', '--path', 'src/a.js', '--lines', '21', '--body', '-', '--media', T + '/red.png', T + '/blue.png', '--json'],
  `Look at this.\n\n<deck-compare before="media/red.png" after="media/blue.png" after-says="Blue"></deck-compare>\n\n${put('diagram', diagram)}\n\nSee [the queue](src/b.js#b30).`));
const id = made.id || made.thread?.id || made.thread;
deck(['reply', id, '--body', '-'], `${put('map', example('map'))}\n\n${put('source', example('source'))}\n\n${put('trace', example('trace'))}\n\n| Before | After |\n| --- | --- |\n| ![Red](media/red.png) | ![Blue](media/blue.png) |`);
// Written past the command's checks, as a file edited by hand could be.
await p.goto(url('&mode=worktree&view=code'));
await p.waitForSelector('section.file');
const evilBody = [`${bad} <script>window.owned=2</script> <div onclick="owned=3">div</div>`, `<deck-compare before="https://example.com/x.png" after="javascript:owned=1" onclick="owned=4" style="position:fixed"></deck-compare>`,
  put('source', evil), put('map', evilMap), `<deck-output><pre>${bad}</pre><pre>b</pre></deck-output>`, '<deck-trace>\nnot closed'].join('\n\n');
const evilId = await p.evaluate(async (body) => (await (await import('/api.js')).post('/api/threads', { wt: window.deck.S.wt, rev: window.deck.S.diff.target, base: window.deck.S.diff.base, side: 'new', path: 'src/a.js', lines: [31, 31], body })).id, evilBody);

await p.evaluate((id) => window.deck.openThread(id), id);
const card = p.locator(`.card[data-tid="${id}"]`);
await card.locator('deck-diagram .node').first().waitFor();
await card.locator('deck-trace button').first().waitFor();
ok('all of them are drawn', (await card.locator('deck-map .hub').count()) === 1 && (await card.locator('deck-source .step').count()) === 5);
ok('its pictures load', await card.locator('deck-compare').first().evaluate(async (e) => { await Promise.all(e.imgs.map((i) => i.decode())); return e.imgs.every((i) => i.naturalWidth === 600); }));
ok('two pictures in a row become a compare', (await card.locator('deck-compare').count()) === 2);
ok('nothing is wider than the panel', await card.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), await card.evaluate((e) => [e.scrollWidth, e.clientWidth].join()));
ok('the list shows words, not data', await p.evaluate(() => !/columns|application/.test(document.querySelector('#convs').textContent.replace(/[\s\S]*<\/script>/, '') && [...document.querySelectorAll('.crow-t, .crow-b')].map((e) => e.textContent).join())));

await card.locator('deck-diagram .node', { hasText: 'Checkout' }).click();
await card.locator('deck-diagram .explore').click();
await card.locator('deck-map #fileView').click();
await p.keyboard.type('jq');
ok('typing in a component stays there', (await card.locator('deck-map #search').inputValue()) === 'jq');
deck(['reply', id, '--body', 'One more.']);
await card.locator('text=One more.').waitFor();
ok('a new reply leaves the diagram as it was', (await card.locator('deck-diagram h1').innerText()) === 'Inside checkout');
await card.locator('deck-diagram .node').first().press('Escape');
await sleep(150);
ok('Escape steps out, the thread stays open', (await card.locator('deck-diagram h1').innerText()) === 'Order delivery');

await p.evaluate((id) => window.deck.openThread(id), evilId);
const other = p.locator(`.card[data-tid="${evilId}"]`);
await other.locator('deck-source .frame').waitFor();
await other.locator('deck-map .hub').waitFor();
await sleep(400);
ok('nothing in a comment runs', await p.evaluate(() => window.owned === undefined));
ok('other HTML stays text', (await other.innerText()).includes('<div onclick="owned=3">div</div>') && (await other.evaluate((e) => {
  const all = (root) => [...root.querySelectorAll('*')].flatMap((n) => [n, ...(n.shadowRoot ? all(n.shadowRoot) : [])]);
  return !all(e).some((n) => n.localName === 'img' && !/^data:|^\/api/.test(n.getAttribute('src')) || n.hasAttribute('onclick') || /javascript/.test(n.getAttribute('href') || ''));
})));
ok('a compare takes files from media/ only', await other.locator('deck-compare').evaluate((e) => !e.hasAttribute('before') && !e.hasAttribute('after') && !e.hasAttribute('style')));

await p.evaluate((id) => window.deck.openThread(id), id);
await card.locator('a', { hasText: 'the queue' }).click();
await p.waitForFunction(() => window.deck.S.focus === 'src/b.js');
ok('a link opens the code', true);
await p.evaluate((id) => window.deck.openThread(id), id);
await card.locator('deck-diagram .node', { hasText: 'Storefront' }).click();
await card.locator('deck-diagram .artifact-ref').click();
await p.waitForFunction(() => document.querySelector('#reader').open && document.querySelector('#reader-title').textContent === 'Why');
ok('a box opens a page', true);
x.done();
