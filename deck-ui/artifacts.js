// The Artifacts side of Deck: the worktree's pages, its context and the
// repo's notes. It covers the review below the top bar, which stays as it
// was, so going back re-creates nothing.
import { $, h, icon, put, copyText, editable, retryBtn } from './dom.js';
import { keep, dropDraft, textOf } from './drafts.js';
import { kind, visible, neighbors, done, sibling, repoFile, codeRef, noteTitle, connections } from './inbox.js';
import { S, on, emit, store, join, writeUrl, codeUrl } from './state.js';
import { goTo } from './codelink.js';
import { get, post } from './api.js';
import { renderMarkdown } from './md.js';
import './components.js';
import { mediaName, showMedia, useComponents, embed, compose, pageStyle } from './media.js';
import { pageTitle } from './commitbar.js';
import { focusGraph } from './graph.js';
import { branchTop } from './keys/branch.js';

const ref = (name, guide = options.guide) =>
  '#artifact=' + encodeURIComponent(name) + (guide ? '&guide=1' : '');
const fromUrl = () => new URLSearchParams(location.hash.slice(1)).get('artifact');
// The worktree's own context, shown first. Not one of the pages: it has no
// Done, archive or place in the guide.
const CONTEXT = '/project/CONTEXT.md';
let hasContext = false;
let notes = [];
let notesFor = null;
// The artifacts never wait for the notes: redraw runs when those arrive.
function list(redraw) {
  const wt = S.wt;
  if (notesFor !== wt) {
    notes = [];
    hasContext = false;
  }
  notesFor = wt;
  const result = get('/api/artifacts', { wt }, { latest: 'artifacts' });
  get('/api/context', { wt }, { latest: 'context' }).then(async ({ text }) => {
    await result;
    if (wt !== S.wt || hasContext === !!text.trim()) return;
    hasContext = !!text.trim();
    redraw();
  }).catch(() => {});
  get('/api/knowledge', { wt, base:S.base || undefined }, { latest: 'knowledge' }).then(async ({ items }) => {
    await result;
    if (wt !== S.wt || JSON.stringify(items) === JSON.stringify(notes)) return;
    notes = items;
    redraw();
  }).catch(() => {}); // the list works without them
  return result;
}

function exportUrl(wt, name) {
  const params = new URLSearchParams({ wt, format:'html' });
  if (name) params.set('name', name);
  return '/api/artifacts/export?' + params;
}

function pick(name) {
  if (!$('#reader').open) {
    history.pushState({ reader: true }, '', ref(name));
  } else {
    history.replaceState(history.state, '', ref(name));
  }
  syncReader();
}

// Following a citation adds a browser history entry. J/K still move in place.
function follow(name) {
  if (!items.some(item => item.name === name) || name === fromUrl()) return;
  if (!sequence().some(item => item.name === name)) {
    options = fresh();
    options.inbox = false;
  }
  open(name);
}

function open(name) {
  const depth = (history.state?.depth || 0) + 1;
  history.pushState({reader: !!history.state?.reader, depth}, '', ref(name, name.startsWith('/') ? false : undefined));
  syncReader();
}

function citation(name, title) {
  return h('a', { 'data-doc':name, onclick(e) {
    if (!e.currentTarget.hasAttribute('href') || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    follow(name);
  } }, title);
}

function localLink(url, alt) {
  if (alt !== undefined) {
    const file = !reading?.repo && mediaName(url);
    return file ? showMedia('/api/artifacts/media?' + new URLSearchParams({ wt:S.wt, name:file }), file, alt) : null;
  }
  const name = !reading?.repo && sibling(url);
  if (name) return citation(name);
  const code = codeRef(url, reading?.name);
  if (code) return h('a', { href:codeUrl(code.path, code.at), class:'doc-code', title:'Open ' + code.path, onclick(e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    toCode(code, e.currentTarget.textContent);
  } });
  const path = repoFile(url, reading?.name);
  if (!path) return null;
  const page = /^\/project\/materials\/([^/]+)$/.exec(path);
  if (page && sibling(page[1])) return citation(page[1]);
  // Not a page and not code: name the file rather than show raw Markdown.
  if (!/\.md$/i.test(path)) return h('span', { title:path.slice(1) });
  return h('a', { href:ref(path, false), title:path.slice(1), onclick(e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (path !== fromUrl()) open(path);
  } });
}

// From a page to the code it mentions. The page keeps its place in the history,
// scroll included, so going back returns to the sentence you left.
function toCode({ path, at }, label, y = $('#reader-body').scrollTop) {
  const page = { name: fromUrl(), title: S.artifactTitle };
  history.replaceState({ ...history.state, scroll: { name: page.name, y } }, '');
  history.pushState({ from: { q: location.search, did: label || path, page: page.title } }, '', location.search);
  hide();
  emit('trail');
  join(() => goTo(path, at, label));
  writeUrl(); // over the code already, only the file changed
}

// A Markdown file from the repo itself. Notes start with a description
// instead of a title, so show that first.
async function repoDoc(wt, name) {
  const path = name.slice(1);
  if (name === CONTEXT) {
    const { text } = await get('/api/context', { wt }, { latest: 'document' });
    return { name, repo:true, kind:'md', title:'Context', text:text.trim() ? text :
      '# Nothing here yet\n\nAsk your agent to **start a Deck brief**. Its pages will show up here, for this worktree only.' };
  }
  const file = await get('/api/file', { wt, path }, { latest: 'document' }).catch(e => {
    throw e.status === 404 ? new Error(path + " isn't in this worktree.") : e;
  });
  const [head, meta] = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(file.text) || ['', ''];
  const about = /^description:[ \t]*(.+)$/m.exec(meta)?.[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  const text = file.text.slice(head.length);
  return { name, repo:true, kind:'md', text:about ? about + '\n\n' + text : text,
    title:/^# +(.+)$/m.exec(text)?.[1] || noteTitle(path) };
}

function updateLinks() {
  const name = fromUrl();
  const {related, incoming, count} = connections(items, name);
  const button = $('#doc-links'), panel = $('#doc-connections');
  button.hidden = !count;
  button.querySelector('span').textContent = 'Links ' + count;
  if (!count) panel.hidePopover();
  function group(label, docs) {
    if (!docs.length) return null;
    return h('section', {}, h('h3', {}, label), ...docs.map(item => citation(item.name, item.title)));
  }
  put(panel, group('Related', related), group('Referenced by', incoming));
  const article = $('#reader-body article');
  if (article) put(article.querySelector('.doc-references'), group('Referenced by', incoming));
  const names = new Set(items.map(item => item.name));
  for (const a of document.querySelectorAll('#reader a[data-doc]')) {
    const target = a.dataset.doc;
    if (target !== name && names.has(target)) {
      a.setAttribute('href', ref(target));
      a.title = target;
    } else {
      a.removeAttribute('href');
      a.title = target === name ? 'This artifact' : 'Artifact unavailable';
    }
  }
}

// Reader commands stay local to the dialog, independent of diff bindings.
const commands = { j:'next', k:'prev', e:'done', c:'copyLink', '/':'find', f:'focus', Escape:'back', h:'back', l:'forward', A:'code', C:'commits', '~':'home' };
function keyFor(action) {
  const key = Object.keys(commands).find(k => commands[k] === action);
  return /^[A-Z]$/.test(key) ? 'Shift+' + key : key;
}

function hint(el, action, title) {
  const key = keyFor(action);
  el.setAttribute('aria-keyshortcuts',key);
  el.title = title + ' (' + key.toUpperCase() + ')';
}

const fresh = () => ({inbox:true, filter:'', query:''});
const lastKey = () => 'artifact-last:' + S.wt;
const guideKey = () => 'artifact-guide:' + S.wt;
const markKey = () => 'artifact-inbox:' + S.wt;
const marks = () => store.get(markKey(), {}) || {};
let options = fresh(), items = [], reading = null, keys = null;
const sequence = () => visible(items, marks(), options);

function showList(host, docs, opts, current) {
  const statuses = marks();
  const pending = docs.filter(item => !done(item, statuses)).length;
  const kinds = [...new Set(docs.map(kind))].sort();
  if (!kinds.includes(opts.filter)) opts.filter = '';
  const select = h('select', { class: 'doc-filter', 'aria-label': 'Filter by artifact kind' },
    h('option', { value: '' }, 'All kinds'), ...kinds.map(label => h('option', { value: label }, label)));
  select.value = opts.filter;
  const search = h('input', { type:'search', class:'doc-search', placeholder:'Find an artifact…', 'aria-label':'Find an artifact' });
  search.value = opts.query;
  if (current) hint(search, 'find', 'Find an artifact');
  const inbox = h('button', {}, 'Inbox ', h('span', {}, String(pending)));
  const all = h('button', {class:'doc-all'}, 'All');
  const results = h('div', { class:'doc-results' });
  const guideTitle = h('strong', { class:'guide-title' }, 'Reading guide');
  const guide = docs.filter(item => item.step);
  if (opts.guide && current && guide.some(item => item.name === current)) store.set(guideKey(), current);
  const last = store.get(guideKey(), null);
  const resume = guide.find(item => item.name === last);
  const guideButton = h('button', { class:'doc-guide', hidden:!guide.length,
    onclick() {
      options = { ...fresh(), guide:true, inbox:false };
      pick((resume || guide[0]).name);
    }
  }, icon('note'), resume ? 'Resume guide' : 'Start guide',
    h('span', null, resume ? resume.step + ' / ' + guide.length : guide.length + (guide.length === 1 ? ' step' : ' steps')));
  function update() {
    const shown = visible(docs, statuses, opts);
    inbox.setAttribute('aria-pressed', String(opts.inbox));
    all.setAttribute('aria-pressed', String(!opts.inbox && !opts.guide));
    guideButton.hidden = !guide.length || !!opts.guide;
    select.hidden = search.hidden = !!opts.guide;
    guideTitle.hidden = !opts.guide;
    put(results, ...shown.map(item => {
      const glyph = item.category && $('#i-' + item.category) ? item.category :
        item.kind === 'html' ? 'code' : 'note';
      const date = new Date(item.modified);
      return h('a', {
        href:ref(item.name, opts.guide), class:'doc-row', title:item.name,
        'aria-current':current === item.name ? 'page' : null,
        onclick(e) {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          options = opts;
          pick(item.name);
        },
      }, opts.guide ? h('b', {class:'doc-step'}, String(item.step)) : icon(glyph), h('span', null, item.title, h('small', null, kind(item))),
      done(item,statuses) ? h('span', {class:'doc-check', 'aria-label':'Done'}, '✓') :
        h('time', {datetime:date.toISOString(), title:date.toLocaleString()},
          date.toLocaleDateString() === new Date().toLocaleDateString()
            ? date.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',hour12:false})
            : date.toLocaleDateString(undefined, {month:'short',day:'numeric'})));
    }));
    if (!shown.length) put(results, h('p', {class:'doc-empty'}, !docs.length ?
      'Save a Markdown or HTML page in project/materials/ to see it here.' :
      opts.inbox && !pending ? 'Inbox clear. Find finished items in All.' : 'No matching artifacts.'));
    if (current) steps(shown);
  }
  // Notes everyone gets with the repo, and what this branch does to them.
  const mine = notes.filter(note => note.change).length;
  const shared = notes.length && h('details', { class:'doc-shared', open:!!opts.shared || (!!current?.startsWith('/') && current !== CONTEXT),
    ontoggle(e) { opts.shared = e.currentTarget.open; } },
  h('summary', {}, 'Knowledge ', h('span', {}, notes.length + (mine ? ' · ' + mine + ' from this branch' : ''))),
  ...notes.map(({ path, change }) => h('a', { href:ref('/' + path, false), class:'doc-row', title:path,
    'aria-current':current === '/' + path ? 'page' : null,
    onclick(e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      pick('/' + path);
    } }, icon('note'), h('span', null, noteTitle(path)), change && h('small', null, change))));
  const about = (hasContext || current === CONTEXT) && h('a', { href:ref(CONTEXT, false), class:'doc-row', title:'project/CONTEXT.md',
    'aria-current':current === CONTEXT ? 'page' : null,
    onclick(e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      pick(CONTEXT);
    } }, icon('book'), h('span', null, 'Context', h('small', null, 'This worktree')));
  function switchList(inbox) {
    if (opts.guide && current) history.replaceState(history.state, '', ref(current, false));
    opts.guide = false;
    opts.inbox = inbox;
    update();
    if (current) updateLinks();
  }
  inbox.onclick = () => switchList(true);
  all.onclick = () => switchList(false);
  select.onchange = () => { opts.filter = select.value; update(); };
  search.oninput = () => { opts.query = search.value; update(); };
  search.onkeydown = e => {
    if (e.key === 'Enter') results.querySelector('a')?.click();
    if (e.key === 'ArrowDown') { e.preventDefault(); results.querySelector('a')?.focus(); }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (search.value) { opts.query = search.value = ''; update(); }
      else if (current) { $('#reader').classList.remove('browsing'); $('#reader-body').focus(); }
      else search.blur();
    }
  };
  const bulk = docs.length && h('a', {
    class:'doc-export', href:exportUrl(S.wt), download:true,
    title:'Download all artifacts as interactive HTML in a ZIP, including Done'
  }, icon('download'), 'Export all');
  put(host, h('div', {class:'doc-tools'}, guideButton,
    h('div', {class:'doc-modes'}, inbox, all,
      h('button', { onclick:openArchive }, 'Archived'), kinds.length > 1 && select),
    h('div', {class:'doc-find'}, guideTitle, search, bulk || null)), about || null, results, shared || null);
  update();
}

async function moveArtifact(item, action, button) {
  const wt = S.wt;
  button.disabled = true;
  try {
    await post('/api/artifacts/' + action, { wt, name:item.name, revision:item.revision });
  } catch (e) {
    if (wt === S.wt && button.isConnected) {
      button.disabled = false;
      window.alert(e.message);
    }
    return;
  }
  if (wt !== S.wt) return;
  if (item.name === 'structure.md') emit('structure-notes');
  if (action === 'restore') {
    const statuses = marks();
    delete statuses[item.name];
    store.set(markKey(), statuses);
    const dialog = $('#artifact-archive');
    if (!dialog.open || !button.isConnected) return;
    dialog.close();
    options = { ...fresh(), inbox:item.status !== 'answered' };
    pick(item.name);
  } else if (reading === item) {
    const { next, prev } = neighbors(sequence(), item.name);
    if (next || prev) pick((next || prev).name);
    else back();
  }
}

async function openArchive() {
  const dialog = $('#artifact-archive'), search = dialog.querySelector('input');
  const results = dialog.querySelector('.doc-results');
  search.value = '';
  search.oninput = null;
  put(results, 'Loading…');
  dialog.showModal();
  search.focus();
  try {
    const { items } = await get('/api/artifacts/archive', { wt:S.wt }, { latest:'archive' });
    if (!dialog.open) return;
    search.oninput = () => {
      const shown = visible(items, {}, {query:search.value});
      put(results, ...shown.map(item => {
        const restore = h('button', { class:'btn', 'aria-label':'Restore ' + item.name }, 'Restore');
        restore.onclick = () => moveArtifact(item, 'restore', restore);
        return h('div', {class:'doc-row'},
          h('span', null, item.title, h('small', null, item.name)), restore);
      }));
      if (!shown.length) put(results, items.length ? 'No matching artifacts.' : 'No archived artifacts.');
    };
    search.oninput();
  } catch (e) {
    if (!e.quiet) put(results, e.message);
  }
}

function steps(shown) {
  const { index, prev, next } = neighbors(shown, fromUrl());
  for (const [id, item] of [['#doc-prev',prev], ['#doc-next',next]]) {
    $(id).disabled = !item;
    $(id).querySelector('span').textContent = item?.title || '';
    $(id).onclick = item ? () => pick(item.name) : null;
  }
  $('#doc-position').textContent = index < 0 ? (shown.length + ' items') : (index + 1) + ' / ' + shown.length;
  const menu = $('#reader-pick');
  const entries = [...shown];
  if (index < 0 && reading) entries.unshift(reading);
  put(menu, ...entries.map(item => h('option', {value:item.name}, item.title)));
  menu.value = fromUrl();
}

// How many pages wait to be read, on the switch.
function showUnread(docs) {
  const n = docs.filter(item => !done(item, marks())).length;
  $('#unread-artifacts').hidden = !n;
  $('#unread-artifacts').textContent = n;
}
async function countUnread() {
  const wt = S.wt;
  if (!wt || S.gone || $('#reader').open || document.hidden) return;
  const result = await get('/api/artifacts', { wt }, { latest:'unread' }).catch(() => null);
  if (result && wt === S.wt) showUnread(result.items);
}

// The switch: back to the page read last here, else the start of the guide,
// else the first page, else the context.
export async function openArtifacts() {
  const wt = S.wt;
  if (!wt || S.gone || $('#reader').open) return;
  const result = await get('/api/artifacts', { wt }, { latest:'unread' }).catch(() => ({ items:[] }));
  if (wt !== S.wt || $('#reader').open) return;
  const docs = result.items, last = store.get(lastKey(), null);
  const name = docs.some(item => item.name === last) || last === CONTEXT ? last
    : (docs.find(item => item.step === 1) || docs[0])?.name || CONTEXT;
  pick(name);
}

function refreshList() {
  showUnread(items);
  updateLinks();
  showList($('#reader-list'), items, options, fromUrl());
  doneButton();
}

function updated() {
  const latest = reading && items.find(item => item.name === reading.name);
  return latest && latest.revision !== reading.revision;
}

function doneButton() {
  const finished = reading && done(reading, marks());
  const button = $('#doc-done');
  button.disabled = !reading || !!reading.repo;
  if (updated()) {
    button.textContent = 'Updated ↻';
    hint(button, 'done', 'Read the updated version');
    return;
  }
  if (reading?.status) {
    button.textContent = finished ? 'Reopen' : textOf(S.wt, 'answer:' + reading.name) ? 'Continue answer' : 'Answer';
    hint(button, 'done', finished ? 'Reopen question' : 'Answer question');
    return;
  }
  button.textContent = finished ? 'Reopen' : '✓ Done';
  hint(button, 'done', finished ? 'Return to Inbox' : 'Mark done');
}

// Escape or leaving the page keeps a started answer (drafts.js); Discard
// throws it away.
let answering = null;
function editAnswer(doc) {
  const dialog = $('#question-editor'), wt = S.wt;
  const form = dialog.querySelector('form'), input = form.querySelector('textarea');
  const submit = form.querySelector('[type=submit]'), error = form.querySelector('[role=alert]');
  const reopen = doc.status === 'answered';
  form.querySelector('strong').textContent = doc.title;
  form.querySelector('p').textContent = reopen
    ? 'Return this question to Inbox for everyone. The previous answer stays in the document.'
    : 'Your answer will be saved in the Markdown file and visible to everyone in this worktree.';
  input.hidden = input.disabled = reopen;
  error.textContent = '';
  const key = 'answer:' + doc.name;
  input.value = reopen ? '' : textOf(wt, key);
  answering = reopen ? null : { wt, repo: S.repo, key, label: 'Answer to ' + doc.title };
  form.querySelector('[type=button]').textContent = input.value ? 'Discard' : 'Cancel';
  submit.textContent = reopen ? 'Reopen question' : 'Save answer';
  submit.disabled = false;
  form.onsubmit = async e => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    try {
      await post('/api/artifacts/answer', { wt, name:doc.name, revision:doc.revision,
        answer:reopen ? null : input.value });
      if (!reopen) dropDraft(wt, key);
      if (reading !== doc) return;
      dialog.close();
      if (!options.guide) options = { ...fresh(), inbox:reopen };
      await syncReader();
      if (!reopen && reading?.name === doc.name) $('#reader-body').scrollTop = $('#reader-body').scrollHeight;
    } catch (err) {
      error.textContent = err.message;
      submit.disabled = false;
    }
  };
  dialog.showModal();
  if (!reopen) input.focus();
}

function toggleDone() {
  if (!reading || $('#doc-done').disabled) return;
  if (updated()) return pick(reading.name);
  if (reading.status) return editAnswer(reading);
  const before = sequence(), {index} = neighbors(before, reading.name);
  const statuses = marks(), finished = done(reading,statuses);
  if (finished) delete statuses[reading.name];
  else statuses[reading.name] = reading.revision;
  store.set(markKey(), statuses);
  const next = before[index+1] || before[index-1];
  if (options.guide && !finished && before[index+1]) pick(before[index+1].name);
  else if (index >= 0 && !finished && options.inbox && next) pick(next.name);
  else refreshList();
}

// Run before the document's own scripts. A private port carries reader
// shortcuts only. Never pass the parent DOM, paths, or arbitrary commands.
function frameKeys(bindings, y) {
  if (y) addEventListener('load', () => scrollTo(0, y));
  const {port1,port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage('deck-keys','*',[port2]);
  let gAt = 0;
  addEventListener('keydown', e => {
    const target = e.composedPath()[0];  // inside a component
    if (e.isTrusted && !e.defaultPrevented && !e.metaKey && !e.altKey && !e.isComposing &&
        !target.isContentEditable && !target.closest('input,textarea,select')) {
      const twice = e.key === 'g' && !e.ctrlKey && Date.now() - gAt < 1000;
      gAt = e.key === 'g' && !twice ? Date.now() : 0;
      const y = e.ctrlKey ? {d: scrollY + innerHeight / 2, u: scrollY - innerHeight / 2}[e.key] : e.key === 'G' ? 1e9 : twice ? 0 : null;
      if (y != null) {
        e.preventDefault();
        return scrollTo(0, y);
      }
    }
    if (!e.isTrusted || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        target.isContentEditable || target.closest('input,textarea,select')) return;
    if (Object.hasOwn(bindings,e.key)) {
      e.preventDefault();
      if (!e.repeat || ['next','prev'].includes(bindings[e.key])) send(e.key);
    }
  });
  let followed;
  // This page has no address of its own: any link left to the browser
  // would load Deck inside the frame.
  addEventListener('click', e => {
    const link = e.composedPath()[0].closest?.('a');
    const href = link && (link.getAttribute('href') ?? link.getAttribute('xlink:href'));
    if (href == null || /^\s*javascript:/i.test(href)) return;
    e.preventDefault();
    if (href.startsWith('#')) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch {}
      const place = id && (document.getElementById(id) || document.getElementsByName(id)[0]);
      if (place) place.scrollIntoView();
      else if (id === 'top') scrollTo(0, 0);
      return;
    }
    if (/^https?:\/\//i.test(href)) {
      if (e.isTrusted) send({url:href});
      return;
    }
    if (e.isTrusted) {
      followed = link;
      send({artifact:link.getAttribute('href'), y:scrollY});
    }
  }, true);
  port1.onmessage = ({data}) => {
    if (data === null) {
      if (followed?.isConnected) {
        const notice = document.createElement('small');
        notice.textContent = 'Artifact unavailable';
        notice.setAttribute('role', 'status');
        followed.after(notice);
        setTimeout(() => notice.remove(), 2400);
      }
      return;
    }
    window.focus();
    document.dispatchEvent(new KeyboardEvent('keydown',{key:data,cancelable:true}));
  };
}

function focusMode(on) {
  $('#reader').classList.remove('browsing');
  $('#reader').classList.toggle('focused',on);
  $('#doc-focus').setAttribute('aria-pressed',String(on));
}
function find() {
  focusMode(false);
  if (options.guide) $('#reader-list .doc-all').click();
  if (matchMedia('(max-width: 840px)').matches) $('#reader').classList.add('browsing');
  const input = $('#reader-list input');
  input?.focus();
  input?.select();
}
let copyTimer;
async function copyLink() {
  if (!reading || reading.name !== fromUrl()) return;
  const button = $('#copy-artifact');
  const ok = await copyText(location.href);
  clearTimeout(copyTimer);
  button.lastElementChild.textContent = ok ? 'Link copied' : 'Copy failed';
  copyTimer = setTimeout(() => { button.lastElementChild.textContent = 'Copy link'; }, 1600);
}

// Leaving the page is a step back in the history; the next place comes after it.
function leaveTo(go) {
  if (!$('#reader').open) return go();
  if (history.state?.reader) window.addEventListener('popstate', go, { once: true });
  back();
  if (!$('#reader').open) go();
}

export const goHome = () => leaveTo(branchTop);

function shortcut(key) {
  switch (commands[key]) {
    case 'next': $('#doc-next').click(); break;
    case 'prev': $('#doc-prev').click(); break;
    case 'done': toggleDone(); break;
    case 'copyLink': copyLink(); break;
    case 'focus': $('#doc-focus').click(); break;
    case 'find': find(); break;
    case 'forward': history.forward(); break;
    case 'code': back(); break;
    case 'commits': leaveTo(focusGraph); break;
    case 'home': goHome(); break;
    case 'back':
      if ($('#doc-connections').matches(':popover-open')) $('#doc-connections').hidePopover();
      else if ($('#reader').classList.contains('browsing')) $('#reader').classList.remove('browsing');
      else if ($('#reader').classList.contains('focused')) focusMode(false);
      else if (history.state?.depth) history.back();
      else back();
      break;
    default: return false;
  }
  return true;
}

// Serve only JSON. Give the document an opaque origin, no parent DOM
// access, forms, popups or top navigation. Inline scripts power diagrams.
const file = async (name) => (await fetch('/' + name)).text();
async function frame(doc, page) {
  const css = page ? pageStyle(await file('style.css') + await file('artifacts.css')) : '';
  const theme = document.documentElement.dataset.theme;
  const body = page ? `<html${theme ? ` data-theme="${theme}"` : ''}><title></title>${css}${page}` : embed(doc.text, doc.media);
  const at = history.state?.scroll;
  const y = at?.name === doc.name ? at.y : 0;
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; media-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><script>(${frameKeys})(${JSON.stringify(commands)}, ${Number(y) || 0});${doc.scripts || ''}</script>` + body;
  return h('iframe', { title: doc.title, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', srcdoc });
}

function title(text) {
  S.artifactTitle = text;
  $('#reader-title').textContent = text || '';
  document.title = pageTitle();
}

function hide() {
  $('#question-editor').close();
  keys?.close();
  keys = reading = null;
  items = [];
  notes = [];
  options = fresh();
  focusMode(false);
  $('#reader').close();
  place();
  put($('#reader-body'));
  put($('#reader-list'));
  put($('#reader-pick'));
  title(null);
}

// Which side is on screen: the switch, and what keys and Tab can reach.
function place() {
  const on = $('#reader').open;
  $('#main').inert = on;
  $('#go-code').setAttribute('aria-pressed', String(!on));
  $('#go-artifacts').setAttribute('aria-pressed', String(on));
  emit('reader');
}

function back() {
  if (history.state?.reader) history.go(-1 - (history.state.depth || 0));
  else {
    history.replaceState(null, '', location.search || '/');
    hide();
  }
}

export async function syncReader() {
  const name = fromUrl(), wt = S.wt, dialog = $('#reader');
  if (!name || !wt || S.gone) {
    if (dialog.open) hide();
    return;
  }
  $('#question-editor').close();
  $('#doc-connections').hidePopover();
  $('#doc-links').hidden = true;
  const opening = !dialog.open;
  const body = $('#reader-body');
  keys?.close();
  keys = reading = null;
  dialog.classList.remove('browsing');
  $('#doc-done').disabled = true;
  $('#doc-archive').disabled = true;
  const download = $('#export-artifact');
  download.hidden = true;
  download.removeAttribute('href');
  title(name);
  put($('#reader-commit'));
  put(body, h('p', { class: 'doc-status' }, 'Loading…'));
  if (opening) {
    steps([]);
    dialog.show(); // not modal: the top bar stays in use
    place();
  }
  body.focus({preventScroll:true});
  const current = () => dialog.open && S.wt === wt && fromUrl() === name;
  const listing = list(() => {
    if (current() && items.length && !$('#reader-list').contains(document.activeElement)) refreshList();
  }).then(result => {
    if (!current()) return;
    items = result.items;
    const active = items.find(item => item.name === name);
    if (active?.step && new URLSearchParams(location.hash.slice(1)).get('guide') === '1') {
      options = { ...fresh(), guide:true, inbox:false };
    } else if (options.guide) {
      options = { ...fresh(), inbox:false };
    }
    if (opening && active && done(active, marks())) options.inbox = false;
    refreshList();
    $('#reader-list [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }).catch(e => { if (current() && !e.quiet) put($('#reader-list'), e.message); });
  try {
    const doc = name.startsWith('/') ? await repoDoc(wt, name)
      : await get('/api/artifacts', { wt, name }, { latest: 'document' });
    const page = doc.kind === 'md' && !doc.repo && compose(renderMarkdown, doc.text, doc.media);
    const framed = doc.kind === 'html' || page ? await frame(doc, page) : null;
    if (!current()) return;
    reading = doc;
    store.set(lastKey(), name);
    if (!doc.repo) {
      $('#doc-archive').disabled = false;
      download.href = exportUrl(wt, doc.name);
      download.hidden = false;
    }
    title(doc.title);
    $('#reader-commit').textContent = doc.commit?.slice(0, 7) || '';
    $('#reader-commit').title = doc.commit || '';
    put(body, framed
      || useComponents(h('article', { class: 'md' },
        doc.status && h('span', {class:'question-state ' + doc.status}, kind(doc)),
        renderMarkdown(doc.text, { tables: true, localLink }), h('div', {class:'doc-references'}))));
    const at = history.state?.scroll;
    body.scrollTop = at?.name === name ? at.y : 0;
    await listing;
    if (current() && doc === reading) { doneButton(); updateLinks(); }
  } catch (e) {
    if (current() && !e.quiet) put(body, h('p', { class: 'doc-status' }, e.message, ' ', retryBtn(syncReader)));
  }
}

// Refresh just the queue. Never tear down a diagram while someone explores it.
let checking = false;
async function checkInbox() {
  const wt = S.wt, active = reading;
  if (checking || !active || document.hidden || !$('#reader').open) return;
  checking = true;
  try {
    const result = await get('/api/artifacts', { wt }, { latest:'inbox-refresh' });
    if (S.wt !== wt || reading !== active || $('#reader-list').contains(document.activeElement)) return;
    if (result.items.length === items.length && result.items.every((item, i) =>
        item.name === items[i].name && item.step === items[i].step && item.revision === items[i].revision)) return;
    items = result.items;
    if (!active.repo && !items.some(item => item.name === active.name)) return syncReader();
    if (options.guide && !items.some(item => item.name === active.name && item.step)) {
      options = { ...fresh(), inbox:false };
      history.replaceState(history.state, '', ref(active.name));
    }
    refreshList();
  } catch {
    // Leave the current list usable through transient network failures.
  } finally {
    checking = false;
  }
}

export function initContext() {
  setInterval(checkInbox, 10000);
  window.addEventListener('focus', () => { checkInbox(); countUnread(); });
  window.addEventListener('storage', e => {
    if (reading && e.key === 'deck:' + markKey()) refreshList();
  });
  const dialog = $('#reader');
  for (const action of ['next','prev','focus']) {
    const button = $('#doc-' + action);
    hint(button, action, button.title);
  }
  const editor = $('#question-editor');
  editor.onkeydown = e => e.stopPropagation();
  const answer = editor.querySelector('textarea'), discard = editor.querySelector('[type=button]');
  keep(answer, () => answering);
  answer.addEventListener('input', () => { discard.textContent = answer.value.trim() ? 'Discard' : 'Cancel'; });
  discard.onclick = () => {
    if (answering) dropDraft(answering.wt, answering.key);
    editor.close();
  };
  editor.onclose = () => {
    answering = null;
    if (reading) doneButton();
    emit('drafts');
  };
  on('resume-answer', async d => {
    const name = d.key.slice('answer:'.length);
    if (!$('#reader').open) history.pushState({ reader: true }, '', ref(name, false));
    await syncReader();
    if (reading?.name === name && reading.status && reading.status !== 'answered') editAnswer(reading);
  });
  const archive = $('#artifact-archive');
  archive.onkeydown = e => e.stopPropagation();
  archive.onclose = () => {
    archive.querySelector('input').oninput = null;
    put(archive.querySelector('.doc-results'));
  };
  $('#doc-archive').onclick = e => {
    if (reading) moveArtifact(reading, 'archive', e.currentTarget);
  };
  on('reset', () => {
    archive.close();
    if (dialog.open) hide();
  });
  // The top bar is outside the dialog: from there the keys work the same.
  document.addEventListener('keydown', e => {
    if (dialog.open && !dialog.contains(e.target) && !e.target.closest?.('dialog') &&
        !(e.target.closest?.('button') && [' ', 'Enter'].includes(e.key))) readerKey(e);
  });
  dialog.onkeydown = e => {
    e.stopPropagation();
    readerKey(e);
  };
  let gAt = 0; // when g was pressed: gg goes to the top
  // The vim scroll keys. A page of its own has them too (frameKeys).
  function scrollKey(e) {
    const body = $('#reader-body');
    if (e.metaKey || e.altKey || e.isComposing || editable(e.target) || e.target.tagName === 'SELECT') return false;
    if (e.ctrlKey) {
      if (e.key === 'd' || e.key === 'u') body.scrollBy({ top: (e.key === 'd' ? 1 : -1) * body.clientHeight / 2 });
      else return false;
      return true;
    }
    const twice = e.key === 'g' && Date.now() - gAt < 1000;
    gAt = e.key === 'g' && !twice ? Date.now() : 0;
    if (e.key === 'G' || twice) body.scrollTop = twice ? 0 : body.scrollHeight;
    return e.key === 'G' || e.key === 'g';
  }
  function readerKey(e) {
    if (!e.defaultPrevented && scrollKey(e)) return e.preventDefault();
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        editable(e.target) || e.target.tagName === 'SELECT') return;
    if (e.repeat && Object.hasOwn(commands, e.key) && !['next','prev'].includes(commands[e.key])) { e.preventDefault(); return; }
    if (e.target.matches('.doc-row') && ['ArrowDown','ArrowUp'].includes(e.key)) {
      e.preventDefault();
      (e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling)?.focus();
    } else if (shortcut(e.key)) e.preventDefault();
    else if (keys && ['diagram','map'].includes(reading?.category) &&
        ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Enter'].includes(e.key) &&
        !e.target.closest('button,a')) {
      e.preventDefault();
      keys.postMessage(e.key);
    }
  }
  window.addEventListener('message', e => {
    const frame = $('#reader-body iframe');
    if (!frame || keys || e.source !== frame.contentWindow || e.data !== 'deck-keys' || !e.ports.length) return;
    keys = e.ports[0];
    keys.onmessage = event => {
      if (!dialog.open || !frame.isConnected || event.target !== keys) return;
      if (typeof event.data === 'string') return shortcut(event.data);
      if (event.data?.url) {
        if (/^https?:\/\//i.test(event.data.url)) window.open(event.data.url, '_blank', 'noopener,noreferrer');
        return;
      }
      const name = sibling(event.data?.artifact);
      const code = !name && codeRef(event.data?.artifact);
      if (name && items.find(item => item.name === reading?.name)?.links?.includes(name)) follow(name);
      else if (code) toCode(code, code.at || code.path.split('/').pop(), event.data.y);
      else keys.postMessage(null);
    };
  });
  $('#doc-focus').onclick = () => focusMode(!dialog.classList.contains('focused'));
  $('#doc-browse').onclick = () => dialog.classList.contains('browsing') ? dialog.classList.remove('browsing') : find();
  $('#doc-done').onclick = toggleDone;

  $('#go-code').onclick = () => { if (dialog.open) back(); };
  $('#go-artifacts').onclick = openArtifacts;
  on('worktree', countUnread);
  on('open-page', pick);
  $('#reader-pick').onchange = e => pick(e.target.value);
  $('#top .brand').onclick = goHome;
  const button = $('#copy-artifact');
  hint(button, 'copyLink', 'Copy link');
  button.onclick = copyLink;
}
