// Context and artifacts belong to the selected worktree. Open a reader over
// the existing review so no navigation or draft state needs re-creating.
import { $, h, icon, put, copyText } from './dom.js';
import { S, on } from './state.js';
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

const kind = item => item.label || (item.kind === 'html' ? 'HTML' : 'Markdown');

function showList(host, items, current) {
  const kinds = [...new Set(items.map(kind))].sort();
  const previous = host.querySelector('select')?.value;
  const select = h('select', { class: 'doc-filter', 'aria-label': 'Filter by artifact kind' },
    h('option', { value: '' }, 'All kinds'), ...kinds.map(label => h('option', { value: label }, label)));
  if (previous && kinds.includes(previous)) select.value = previous;
  const results = h('div', {});
  select.onchange = () => {
    const shown = select.value ? items.filter(item => kind(item) === select.value) : items;
    put(results, rows(shown, current));
  };
  put(host, kinds.length > 1 && select, results);
  select.onchange();
}

function rows(items, current) {
  const result = [];
  const today = new Date().toDateString();
  let last;
  for (const item of items) {
    const date = new Date(item.modified);
    const day = date.toDateString();
    if (last !== day) {
      result.push(h('div', { class: 'doc-day' }, day === today ? 'Today' :
        date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })));
      last = day;
    }
    const glyph = item.category && $('#i-' + item.category) ? item.category :
      item.kind === 'html' ? 'code' : 'note';
    result.push(h('a', {
      href: ref(item.name), class: 'doc-row', title: item.name,
      'aria-current': current === item.name ? 'page' : null,
      onclick(e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        pick(item.name);
      },
    }, icon(glyph), h('span', null, item.title, h('small', null, kind(item))),
    h('time', { datetime: date.toISOString() }, date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }))));
  }
  return result.length ? result : h('p', { class: 'muted' }, 'Save a Markdown or HTML page in project/materials/ to see it here.');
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
    count.textContent = items.length;
    showList(docs, items);
  }).catch(explain(docs));
}

// Serve only JSON. Give the document an opaque origin, no parent DOM
// access, forms, popups or top navigation. Inline scripts power diagrams.
function frame(doc) {
  const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
  const srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">` + doc.text;
  return h('iframe', { title: doc.title, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', srcdoc });
}

function title(text) {
  S.artifactTitle = text;
  $('#reader-title').textContent = text || '';
  document.title = pageTitle();
}

function hide() {
  $('#reader').close();
  put($('#reader-body'));
  put($('#reader-list'));
  put($('#reader-pick'));
  title(null);
}

function back() {
  if (history.state?.reader) history.back();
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
  const body = $('#reader-body'), menu = $('#reader-pick');
  title(name);
  put($('#reader-commit'));
  put(body, h('p', { class: 'doc-status' }, 'Loading…'));
  if (!dialog.open) dialog.showModal();
  const current = () => dialog.open && S.wt === wt && fromUrl() === name;
  list().then(({ items }) => {
    if (!current()) return;
    showList($('#reader-list'), items, name);
    put(menu, ...items.map(item => h('option', { value: item.name }, item.title)));
    menu.value = name;
    $('#reader-list [aria-current]')?.scrollIntoView({ block: 'nearest' });
  }).catch(e => { if (current() && !e.quiet) put($('#reader-list'), e.message); });
  try {
    const doc = await get('/api/artifacts', { wt, name }, { latest: 'document' });
    if (!current()) return;
    title(doc.title);
    $('#reader-commit').textContent = doc.commit?.slice(0, 7) || '';
    $('#reader-commit').title = doc.commit || '';
    put(body, doc.kind === 'html' ? frame(doc)
      : h('article', { class: 'md' }, renderMarkdown(doc.text, { tables: true })));
    body.scrollTop = 0;
  } catch (e) {
    if (current() && !e.quiet) put(body, h('p', { class: 'doc-status' }, e.message));
  }
}

export function initContext() {
  const panel = $('#context'), dialog = $('#reader');
  on('reset', () => {
    panel.hidePopover();
    put(panel);
    if (dialog.open) hide();
  });
  panel.ontoggle = e => {
    if (e.newState === 'open' && S.wt) showTabs(panel);
  };
  panel.onkeydown = e => e.stopPropagation();
  dialog.onkeydown = e => e.stopPropagation();
  dialog.oncancel = e => { e.preventDefault(); back(); };
  $('#back-diff').onclick = back;
  $('#reader-pick').onchange = e => pick(e.target.value);
  const button = $('#copy-artifact');
  button.onclick = async () => {
    const ok = await copyText(location.href);
    button.lastElementChild.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { button.lastElementChild.textContent = 'Copy link'; }, 1600);
  };
}
