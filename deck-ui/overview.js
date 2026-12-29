// The branch overview, above the commits: what the branch is for, its main
// additions with links down into the code, and what needs a closer look.
// An agent saves it as project/context.json; Deck only reads it.

import { $, h, icon, put } from './dom.js';
import { S, on, emit } from './state.js';
import { get } from './api.js';
import { renderMarkdown } from './md.js';
import { opening, newer } from './overview-model.js';
import { codeLink, goTo, showName } from './codelink.js';
import { noteTitle } from './inbox.js';

let now = null; // {wt, overview, text (an older free-text context), problem, updated}

// A link from outside (deck open --code path#name) says where to land.
let landing = new URLSearchParams(location.search).get('at');

// A page that says more, opened over the overview.
const pageLink = (name, key, label) => h('a', { href: '#artifact=' + encodeURIComponent(name), class: 'to-code to-page', title: 'Read ' + name, dataset: { focusKey: key }, onclick(e) {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  emit('open-page', name);
} }, icon(label ? 'proof' : 'note'), h('span', null, label || noteTitle(name).replace(/\.html$/i, '').replace(/^./, (c) => c.toUpperCase())));

const opened = new Set(); // what the reader unfolded, by its titles from the top

function addition(item, i, all, above = '') {
  const key = above + '\n' + item.title;
  const uses = item.uses || [];
  const link = codeLink(item.code, item.title, key);
  const text = [h('b', null, item.title), ' ', h('span', null, item.text)];
  const list = uses.length > 0 && h('ul', { hidden: !opened.has(key) }, uses.map((x, j) => addition(x, j, uses, key)));
  return h('li', null, h('div', { class: 'ov-row' },
    !list ? h('div', { class: 'ov-text' }, text) : h('button', { type: 'button', class: 'ov-text', 'aria-expanded': String(!list.hidden), onclick(e) {
      list.hidden = !list.hidden;
      if (list.hidden) opened.delete(key);
      else opened.add(key);
      e.currentTarget.setAttribute('aria-expanded', String(!list.hidden));
    } }, icon('right'), text),
    item.proof ? h('span', { class: 'ov-links' }, pageLink(item.proof, key + '\nproof', 'Proof'), link) : link), list);
}

// Nothing written yet: what will be here.
function placeholders(box) {
  const card = (title, text) => h('li', { class: 'ov-blank' }, h('b', null, title), h('p', null, text));
  box.classList.add('blank');
  put(box,
    h('h1', null, 'What this branch is'),
    h('p', { class: 'ov-summary' }, 'What it does and why, in a sentence or two.'),
    h('section', null, h('h2', null, 'Next up'), h('ul', { class: 'ov-next' }, h('li', null, icon('arrow'), 'The next step'))),
    h('section', null, h('h2', null, 'Needs your attention'), h('ul', { class: 'ov-cards' }, card('What could go wrong', 'What to check, with a link to the code or a page that says more.'))),
    h('section', null, h('h2', null, 'Added'), h('ul', { class: 'ov-cards' }, card('The main additions', 'What each one does, with a link to the code.'))),
    h('p', { class: 'ov-ask' }, 'Nothing here yet. Ask your agent to fill in the overview.'));
}

function render() {
  const box = $('#overview');
  const c = now && now.wt === S.wt ? now : {};
  const o = c.overview || { summary: opening(c.text || '') };
  box.hidden = !c.wt;
  box.classList.remove('blank');
  if (box.hidden) return put(box);
  if (!c.problem && !c.overview && !o.summary) return placeholders(box);
  if (c.problem) return put(box, h('p', { class: 'ov-late' }, c.problem));
  const late = S.log && S.log.nodes ? newer(S.log.nodes, c.updated) : 0;
  const { attention = [], added = [], next = [] } = o; // keep is for the agents (deck)
  const section = (title, ...kids) => h('section', null, h('h2', null, title), ...kids);
  put(box,
    o.title && h('h1', null, o.title),
    c.overview ? h('p', { class: 'ov-summary' }, o.summary) : h('div', { class: 'ov-summary md' }, renderMarkdown(o.summary)),
    late > 0 && h('p', { class: 'ov-late' }, `${late} commit${late === 1 ? ' is' : 's are'} newer than this overview`),
    next.length > 0 && section('Next up', h('ul', { class: 'ov-next' }, next.map((x) => h('li', null, icon('arrow'), x)))),
    attention.length > 0 && section('Needs your attention', h('ul', { class: 'ov-cards' }, attention.map((x) =>
      h('li', x.code || x.page ? null : { tabindex: '-1', dataset: { focusKey: x.title } }, h('b', null, x.title), h('p', null, x.text),
        x.page ? pageLink(x.page, x.title) : codeLink(x.code, x.title, x.title))))),
    added.length > 0 && section('Added', h('ul', { class: 'ov-added' }, added.map((x, i) => addition(x, i, added)))),
    !c.overview && h('a', { class: 'ov-more', href: '#artifact=' + encodeURIComponent('/project/CONTEXT.md') }, 'Read all of it'));
}

async function load() {
  const wt = S.wt;
  if (!wt) return;
  try {
    const got = await get('/api/context', { wt }, { latest: 'overview' });
    if (S.wt !== wt || JSON.stringify(got) === JSON.stringify(now)) return;
    now = got;
    render();
  } catch { /* the commits work without it */ }
}

export function initOverview() {
  on('worktree', () => { render(); load(); });
  on('surface', () => { if (S.commits) load(); });
  on('graph', render);
  on('open-code', ({ path, at, title }) => goTo(path, at, title)); // from a comment
  on('files', () => {
    if (!landing || S.surface !== 'code' || !S.focus || !S.diff || S.diff.structure) return;
    const at = landing;
    landing = null;
    showName(S.focus, at);
  });
  window.addEventListener('focus', load);
  load();
}
