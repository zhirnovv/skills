// Context and artifacts belong to the selected worktree. Open a reader over
// the existing review so no navigation or draft state needs re-creating.
import { $, h, icon, put, copyText, editable } from './dom.js';
import { kind, visible, neighbors, done, sibling, connections } from './inbox.js';
import { S, on, store } from './state.js';
import { get } from './api.js';
import { renderMarkdown } from './md.js';
import { pageTitle } from './commitbar.js';

const ref = (name) => '#artifact=' + encodeURIComponent(name);
const fromUrl = () => new URLSearchParams(location.hash.slice(1)).get('artifact');
const list = () => get('/api/artifacts', { wt: S.wt }, { latest: 'artifacts' });

function pick(name) {
  if (!$('#reader').open) {
    $('#context').hidePopover();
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
  const depth = (history.state?.depth || 0) + 1;
  history.pushState({reader: !!history.state?.reader, depth}, '', ref(name));
  syncReader();
}

function citation(name, title) {
  return h('a', { 'data-doc':name, onclick(e) {
    if (!e.currentTarget.hasAttribute('href') || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    follow(name);
  } }, title);
}

function localLink(url) {
  const name = sibling(url);
  return name && citation(name);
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
const commands = { j:'next', k:'prev', e:'done', '/':'find', f:'focus', Escape:'back' };
function hint(el, action, title) {
  const key = Object.keys(commands).find(k => commands[k] === action);
  el.setAttribute('aria-keyshortcuts',key);
  el.title = title + ' (' + key.toUpperCase() + ')';
}

const fresh = () => ({inbox:true, filter:'', query:''});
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
  const all = h('button', {}, 'All');
  const results = h('div', { class:'doc-results' });
  function update() {
    const shown = visible(docs, statuses, opts);
    inbox.setAttribute('aria-pressed', String(opts.inbox));
    all.setAttribute('aria-pressed', String(!opts.inbox));
    put(results, ...shown.map(item => {
      const glyph = item.category && $('#i-' + item.category) ? item.category :
        item.kind === 'html' ? 'code' : 'note';
      const date = new Date(item.modified);
      return h('a', {
        href:ref(item.name), class:'doc-row', title:item.name,
        'aria-current':current === item.name ? 'page' : null,
        onclick(e) {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          options = opts;
          pick(item.name);
        },
      }, icon(glyph), h('span', null, item.title, h('small', null, kind(item))),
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
  inbox.onclick = () => { opts.inbox = true; update(); };
  all.onclick = () => { opts.inbox = false; update(); };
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
  put(host, h('div', {class:'doc-tools'}, h('div', {class:'doc-modes'}, inbox, all, kinds.length > 1 && select), search), results);
  update();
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

function refreshList() {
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
  button.disabled = !reading;
  if (updated()) {
    button.textContent = 'Updated ↻';
    hint(button, 'done', 'Read the updated version');
    return;
  }
  button.textContent = finished ? 'Reopen' : '✓ Done';
  hint(button, 'done', finished ? 'Return to Inbox' : 'Mark done');
}

function toggleDone() {
  if (!reading || $('#doc-done').disabled) return;
  if (updated()) return pick(reading.name);
  const before = sequence(), {index} = neighbors(before, reading.name);
  const statuses = marks(), finished = done(reading,statuses);
  if (finished) delete statuses[reading.name];
  else statuses[reading.name] = reading.revision;
  store.set(markKey(), statuses);
  const next = before[index+1] || before[index-1];
  if (index >= 0 && !finished && options.inbox && next) pick(next.name);
  else refreshList();
}

function showTabs(panel) {
  const info = h('div', {}, 'Loading…');
  const docs = h('div', { hidden: true }, 'Loading…');
  const count = h('span', { class: 'doc-count' });
  const tab = (label, active) => h('button', { class: 'btn ghost', 'aria-pressed': String(active),
    onclick: () => {
      info.hidden = !active;
      docs.hidden = active;
      context.setAttribute('aria-pressed', String(active));
      artifacts.setAttribute('aria-pressed', String(!active));
    } }, label, !active && count);
  const context = tab('Context', true), artifacts = tab('Artifacts', false);
  put(panel, h('div', { class: 'doc-tabs' }, context, artifacts), info, docs);
  const explain = (host) => (e) => { if (!e.quiet) put(host, e.message); };
  get('/api/context', { wt: S.wt }, { latest: 'context' }).then(({ text }) => {
    put(info, text.trim() ? h('div', { class: 'md' }, renderMarkdown(text))
      : h('p', { class: 'muted' }, 'No local context in project/CONTEXT.md yet.'));
  }).catch(explain(info));
  list().then(({ items }) => {
    const pending = marks();
    count.textContent = items.filter(item => !done(item,pending)).length;
    showList(docs, items, fresh());
  }).catch(explain(docs));
}

// Run before the document's own scripts. A private port carries reader
// shortcuts only. Never pass the parent DOM, paths, or arbitrary commands.
function frameKeys(bindings) {
  const {port1,port2} = new MessageChannel();
  const send = port1.postMessage.bind(port1);
  parent.postMessage('deck-keys','*',[port2]);
  addEventListener('keydown', e => {
    if (!e.isTrusted || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        e.target.isContentEditable || e.target.closest('input,textarea,select')) return;
    if (Object.hasOwn(bindings,e.key)) {
      e.preventDefault();
      if (!e.repeat || ['next','prev'].includes(bindings[e.key])) send(e.key);
    }
  });
  let followed;
  addEventListener('click', e => {
    const link = e.target.closest('a[data-artifact]');
    if (!link) return;
    e.preventDefault();
    if (e.isTrusted) {
      followed = link;
      send({artifact:link.getAttribute('href')});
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
  if (matchMedia('(max-width: 840px)').matches) $('#reader').classList.add('browsing');
  const input = $('#reader-list input');
  input?.focus();
  input?.select();
}
function shortcut(key) {
  switch (commands[key]) {
    case 'next': $('#doc-next').click(); break;
    case 'prev': $('#doc-prev').click(); break;
    case 'done': toggleDone(); break;
    case 'focus': $('#doc-focus').click(); break;
    case 'find': find(); break;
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
function frame(doc) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><script>(${frameKeys})(${JSON.stringify(commands)});</script>` + doc.text;
  return h('iframe', { title: doc.title, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', srcdoc });
}

function title(text) {
  S.artifactTitle = text;
  $('#reader-title').textContent = text || '';
  document.title = pageTitle();
}

function hide() {
  keys?.close();
  keys = reading = null;
  items = [];
  options = fresh();
  focusMode(false);
  $('#reader').close();
  put($('#reader-body'));
  put($('#reader-list'));
  put($('#reader-pick'));
  title(null);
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
  $('#doc-connections').hidePopover();
  $('#doc-links').hidden = true;
  const opening = !dialog.open;
  const body = $('#reader-body');
  keys?.close();
  keys = reading = null;
  dialog.classList.remove('browsing');
  $('#doc-done').disabled = true;
  title(name);
  put($('#reader-commit'));
  put(body, h('p', { class: 'doc-status' }, 'Loading…'));
  if (opening) {
    steps([]);
    dialog.showModal();
  }
  body.focus({preventScroll:true});
  const current = () => dialog.open && S.wt === wt && fromUrl() === name;
  const listing = list().then(result => {
    if (!current()) return;
    items = result.items;
    const active = items.find(item => item.name === name);
    if (opening && active && done(active, marks())) options.inbox = false;
    refreshList();
    $('#reader-list [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }).catch(e => { if (current() && !e.quiet) put($('#reader-list'), e.message); });
  try {
    const doc = await get('/api/artifacts', { wt, name }, { latest: 'document' });
    if (!current()) return;
    reading = doc;
    title(doc.title);
    $('#reader-commit').textContent = doc.commit?.slice(0, 7) || '';
    $('#reader-commit').title = doc.commit || '';
    put(body, doc.kind === 'html' ? frame(doc)
      : h('article', { class: 'md' }, renderMarkdown(doc.text, { tables: true, localLink }), h('div', {class:'doc-references'})));
    body.scrollTop = 0;
    await listing;
    if (current() && doc === reading) { doneButton(); updateLinks(); }
  } catch (e) {
    if (current() && !e.quiet) put(body, h('p', { class: 'doc-status' }, e.message));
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
        item.name === items[i].name && item.revision === items[i].revision)) return;
    items = result.items;
    refreshList();
  } catch {
    // Leave the current list usable through transient network failures.
  } finally {
    checking = false;
  }
}

export function initContext() {
  setInterval(checkInbox, 10000);
  window.addEventListener('focus', checkInbox);
  window.addEventListener('storage', e => {
    if (reading && e.key === 'vr:' + markKey()) refreshList();
  });
  const panel = $('#context'), dialog = $('#reader');
  for (const action of ['next','prev','focus']) {
    const button = $('#doc-' + action);
    hint(button, action, button.title);
  }
  on('reset', () => {
    panel.hidePopover();
    put(panel);
    if (dialog.open) hide();
  });
  panel.ontoggle = e => {
    if (e.newState === 'open' && S.wt) showTabs(panel);
  };
  panel.onkeydown = e => e.stopPropagation();
  dialog.onkeydown = e => {
    e.stopPropagation();
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing ||
        editable(e.target) || e.target.tagName === 'SELECT') return;
    if (e.repeat && ['done','focus','back'].includes(commands[e.key])) { e.preventDefault(); return; }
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
  };
  window.addEventListener('message', e => {
    const frame = $('#reader-body iframe');
    if (!frame || keys || e.source !== frame.contentWindow || e.data !== 'deck-keys' || !e.ports.length) return;
    keys = e.ports[0];
    keys.onmessage = event => {
      if (!dialog.open || !frame.isConnected || event.target !== keys) return;
      if (typeof event.data === 'string') return shortcut(event.data);
      const name = sibling(event.data?.artifact);
      if (name && items.find(item => item.name === reading?.name)?.links?.includes(name)) follow(name);
      else keys.postMessage(null);
    };
  });
  dialog.oncancel = e => { e.preventDefault(); shortcut('Escape'); };
  $('#doc-focus').onclick = () => focusMode(!dialog.classList.contains('focused'));
  $('#doc-browse').onclick = () => dialog.classList.contains('browsing') ? dialog.classList.remove('browsing') : find();
  $('#doc-done').onclick = toggleDone;

  $('#back-diff').onclick = back;
  $('#reader-pick').onchange = e => pick(e.target.value);
  const button = $('#copy-artifact');
  button.onclick = async () => {
    const ok = await copyText(location.href);
    button.lastElementChild.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.lastElementChild.textContent = 'Copy link'; }, 1600);
  };
}
