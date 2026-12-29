import { up, ok, sleep } from './lib.mjs';
const x = await up();
const { p, w, g, url } = x;
const pane = async () => {
  if (await p.evaluate(() => deck.S.layout.hidden.right)) {
    ok('button marked', !(await p.$eval('#kept', (e) => e.hidden)));
    await p.click('#toggle-right');
    await sleep(200);
  }
};
p.setDefaultTimeout(5000);
const shelf = () =>
  p.$eval('#unsent-slot', (e) => e.innerText + [...e.querySelectorAll('textarea')].map((t) => t.value).join('|'));
const draft = () =>
  p.evaluate(() => {
    const t = document.querySelector('#draft-slot textarea');
    return t && { t: t.value, loc: document.querySelector('#draft-slot .loc').textContent, f: document.activeElement === t };
  });
const post = (b) =>
  p
    .evaluate(async (b) => {
      const { post } = await import('/api.js');
      return post('/api/threads', { wt: deck.S.wt, rev: deck.S.diff.target, base: deck.S.diff.base, side: 'new', ...b });
    }, b)
    .catch((e) => console.log(e.message));
await p.goto(url('&mode=worktree&view=code'));
await p.waitForSelector('section.file');
await sleep(1200);
console.log(await p.evaluate(() => ({ s: deck.S.surface, n: deck.S.files.length })));
const th = await post({ path: 'src/a.js', lines: [21, 21], body: 'first' });
await sleep(900);
// Threads are answered in the terminal; a reply an older Deck kept can be copied.
await p.evaluate((id) => deck.openThread(id), th.id);
await sleep(300);
ok('a thread is only read', await p.$eval(`.card[data-tid="${th.id}"]`, (e) => !e.querySelector('textarea') && !/Reply|Resolve|Clear/.test(e.innerText)));
await p.evaluate(async (id) => {
  const { saveDraft } = await import('/drafts.js');
  saveDraft({ wt: deck.S.wt, repo: deck.S.repo, key: 'reply:' + id, label: 'Reply on ' + id, text: 'half a reply' });
}, th.id);
// line comment
await p.evaluate(async () => {
  const { openDraft } = await import('/composer.js');
  openDraft(deck.S.byPath.get('src/a.js'), 'additions', 41, 41);
});
await sleep(200);
await p.fill('#draft-slot textarea', 'half a comment');
ok('button says Discard', (await p.$eval('#draft-slot .c-btns', (e) => e.innerText)).includes('Discard'));
let asked = 0;
p.on('dialog', (d) => {
  asked++;
  d.accept();
});
w('src/a.js', '// new top\n' + (await (await import('fs')).promises.readFile(x.D + '/src/a.js', 'utf8')));
await p.reload();
await p.waitForSelector('section.file');
await sleep(1800);
let d = await draft();
ok('comment back after reload, on its moved line', d && d.t === 'half a comment' && /42/.test(d.loc) && !d.f, JSON.stringify(d));
ok('no leave prompt', !asked);
ok('an old reply is on the shelf', (await shelf()).includes('half a reply'));
await pane();
ok('to copy, not to continue', !(await p.isVisible('#unsent-slot button:has-text("Continue")')) && (await p.isVisible('#unsent-slot button:has-text("Copy")')));
await p.click('#unsent-slot button:has-text("Discard")');
await sleep(200);
ok('shelf empty', !(await shelf()));
// file leaves the view and returns
await p.evaluate(async () => {
  const n = deck.S.log.nodes[0].sha;
  const { pickCommit } = await import('/graph.js');
  pickCommit(n);
});
await sleep(1500);
ok('other commit: on shelf', (await shelf()).includes('half a comment'), await shelf());
await p.goBack();
await sleep(1500);
d = await draft();
ok('back: reopened', d && d.t === 'half a comment', JSON.stringify(d));
// discard
await p.click('#draft-slot .c-btns button:has-text("Discard")');
await sleep(100);
await p.reload();
await p.waitForSelector('section.file');
await sleep(1200);
ok('discarded stays gone', !(await draft()) && !(await shelf()).includes('half a comment'));
// dialog comment
await p.evaluate(() => import('/structure.js').then((m) => m.setSurface('structure')));
await sleep(700);
await p.click('.st-row[data-path="src/a.js"] .st-add');
await p.fill('#st-form textarea', 'about the file');
await p.keyboard.press('Escape');
await sleep(200);
ok('dialog closed', !(await p.$eval('#st-dialog', (e) => e.open)));
ok('file comment on shelf', (await shelf()).includes('about the file'));
await pane();
await x.shot('shelf');
await p.reload();
await sleep(1500);
await pane();
await p.click('#unsent-slot button:has-text("Continue")');
await sleep(200);
ok('continue reopens it', (await p.$eval('#st-form textarea', (e) => e.value)) === 'about the file');
await p.click('#st-form .primary');
await sleep(900);
ok('sent, shelf empty', !(await shelf()), await shelf());
ok('thread made', await p.evaluate(() => deck.S.threads.some((t) => t.scope === 'file' && t.path === 'src/a.js')));
// answer
await p.goto(url('&view=structure#artifact=q.md'));
await p.reload();
await sleep(1200);
await p.click('#doc-done');
await p.fill('#question-editor textarea', 'because');
await p.keyboard.press('Escape');
await sleep(200);
ok('answer: button', (await p.textContent('#doc-done')) === 'Continue answer', await p.textContent('#doc-done'));
await p.reload();
await sleep(1200);
await p.click('#doc-done');
ok('answer back', (await p.$eval('#question-editor textarea', (e) => e.value)) === 'because');
await p.keyboard.press('Escape');
await p.click('#go-code');
await sleep(400);
ok('answer on shelf', (await shelf()).includes('because'));
await pane();
await p.click('#unsent-slot button:has-text("Continue")');
await sleep(900);
ok('continue answer', (await p.$eval('#question-editor textarea', (e) => e.value)) === 'because');
await p.click('#question-editor [type=submit]');
await sleep(900);
ok('answered, shelf empty', !(await shelf()));
// other tab
const p2 = await x.c.newPage();
await p2.goto(url('&mode=worktree&view=code'));
await p2.waitForSelector('section.file');
await sleep(1200);
await p2.evaluate(async () => {
  const { openDraft } = await import('/composer.js');
  openDraft(deck.S.byPath.get('src/b.js'), 'additions', 31, 31);
});
await sleep(200);
await p2.fill('#draft-slot textarea', 'from tab two');
await p.bringToFront();
await sleep(300);
ok('other tab sees it', (await shelf()).includes('from tab two'), await shelf());
x.done();
