// From one commit's code back to its files: they show, whatever the way back.
import { up, ok, sleep } from './lib.mjs';
const x = await up();
const { p, url, g } = x;
p.setDefaultTimeout(5000);
const sha = g('rev-parse', 'HEAD');
const files = () => p.evaluate(() => [document.querySelector('#st-count').textContent, document.querySelector('#structure').innerText.includes('b.js')].join());
const ways = { 'browser back': () => p.goBack(), h: () => p.keyboard.press('h'), '-': () => p.keyboard.press('-'), 'the path': () => p.click('.cb-up:not(.cb-top)') };
for (const [name, back] of Object.entries(ways)) {
  await p.goto(url(`&view=structure&mode=commits&to=${sha}`));
  await sleep(1000);
  await p.keyboard.press('s');
  await p.keyboard.press('s');
  await p.waitForFunction(() => deck.S.surface === 'code' && deck.S.files.length);
  await sleep(500);
  await back();
  await p.waitForFunction(() => deck.S.surface === 'structure');
  await sleep(900);
  const got = await files();
  ok(`${name}: the files are there`, !/Loading/.test(got) && got.endsWith('true'), got);
}
await x.done();
