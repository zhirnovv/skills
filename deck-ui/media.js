// Pictures and recordings on a page, and which components show them. Also runs
// in exported pages, so it imports nothing.

function make(tag, props = {}, ...kids) {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter(Boolean));
  return e;
}

// The file in media/ that a page's image points to, or null.
export function mediaName(url) {
  const found = /^(?:\.\/)?media\/([^/\\?#]+\.(?:png|jpe?g|gif|webp|webm|mp4))$/i.exec(url);
  try { return found && decodeURIComponent(found[1]); } catch { return null; }
}

export function showMedia(src, name, says) {
  const video = /\.(webm|mp4)$/i.test(name);
  const box = make('span', { className: 'doc-media' });
  const gone = () => box.replaceChildren(make('span', { className: 'doc-missing', textContent: `media/${name} can't be shown` }));
  if (!src) return gone(), box;
  let item;
  if (video) {
    item = make('video', { controls: true, playsInline: true, muted: true, preload: 'metadata', src, onerror: gone });
    item.setAttribute('aria-label', says);
  } else {
    item = make('button', { type: 'button', title: 'Full size', onclick: () => enlarge(item) },
      make('img', { alt: says, src, onerror: gone }));
  }
  box.append(item, make('small', { textContent: says }));
  return box;
}

// One picture at full size. Its neighbours in the table row take its exact
// place, so what differs jumps out.
function enlarge(button) {
  const row = button.closest('tr');
  const all = row ? [...row.querySelectorAll('.doc-media button')] : [button];
  const heads = row ? [...row.closest('table').querySelectorAll('tr:first-child > th')] : [];
  let at = all.indexOf(button);
  const img = make('img'), label = make('strong'), says = make('span');
  function show(i) {
    at = (i + all.length) % all.length;
    const from = all[at].querySelector('img');
    img.src = from.src;
    img.alt = says.textContent = from.alt;
    label.textContent = heads[all[at].closest('td')?.cellIndex]?.textContent || '';
  }
  const flip = all.length > 1 && make('button', { type: 'button', className: 'btn', textContent: 'Flip (Space)', onclick: () => show(at + 1) });
  const dialog = make('dialog', { className: 'media-full' },
    make('header', {}, label, says, flip, make('button', { type: 'button', className: 'btn', textContent: 'Close', onclick: () => dialog.close() })), img);
  dialog.setAttribute('aria-label', 'Picture at full size');
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ' ': 1 }[e.key];
    if (!step || all.length < 2) return;
    e.preventDefault();
    show(at + step);
  };
  img.onclick = () => (all.length > 1 ? show(at + 1) : dialog.close());
  dialog.onclose = () => {
    dialog.remove();
    all[at].focus();
  };
  show(at);
  document.body.append(dialog);
  dialog.showModal();
}

// What components.js makes better than plain Markdown can: a row of two
// pictures becomes one to drag across, and a ```before block followed by an
// ```after block becomes a pair.
export function useComponents(article) {
  for (const table of article.querySelectorAll('table:has(.doc-media)')) {
    const [head, ...rows] = table.rows;
    const pairs = rows.map((row) => [...row.cells].map((cell) => cell.childNodes.length === 1 && cell.querySelector(':scope > .doc-media img')));
    if (!pairs.length || !pairs.every((p) => p.length === 2 && p[0] && p[1])) continue;
    table.replaceWith(...pairs.map(([before, after]) => {
      const e = make('deck-compare');
      for (const [side, img] of [['before', before], ['after', after]]) {
        e.setAttribute(side, img.getAttribute('src'));
        e.setAttribute(side + '-says', img.alt);
      }
      e.setAttribute('labels', [...head.cells].map((c) => c.textContent.replaceAll(',', ' ')).join());
      return e;
    }));
  }
  for (const code of article.querySelectorAll('pre > code[data-lang=before]')) {
    const left = code.parentElement, right = left.nextElementSibling;
    if (!right?.matches('pre') || !right.querySelector(':scope > code[data-lang=after]')) continue;
    const pair = make('deck-output');
    left.before(pair);
    pair.append(left, right);
    pair.connectedCallback?.();
  }
  return article;
}

// A page that mixes Markdown with its own HTML, as one HTML text for the
// sandbox, or null when it is Markdown alone. The Markdown looks as it does
// everywhere; the page's HTML goes in untouched, with Deck's colours to use.
export function compose(renderMarkdown, text, files = {}) {
  const parts = [], article = make('article', { className: 'md' });
  article.append(renderMarkdown(text, { tables: true, html: parts, localLink(url, alt) {
    if (alt === undefined) {
      const a = make('a');
      a.setAttribute('href', url);
      return a;
    }
    const name = mediaName(url);
    if (!name) return null;
    const src = Object.hasOwn(files, name) && files[name];
    if (!src) return showMedia(null, name, alt);
    const item = make(/\.(webm|mp4)$/i.test(name) ? 'video' : 'img');
    for (const [k, v] of Object.entries(item.tagName === 'VIDEO' ? { src, controls: '', muted: '', playsinline: '', 'aria-label': alt } : { src, alt })) item.setAttribute(k, v);
    return make('span', { className: 'doc-media' }, item, make('small', { textContent: alt }));
  } }));
  if (!parts.length) return null;
  return `<body><main id="reader-body">${useComponents(article).outerHTML.replace(/<!--deck-html-(\d+)-->/g, (all, i) => embed(parts[i], files))}</main>`;
}

// Around a mixed page: Deck's own look, on a page that scrolls by itself.
export const pageStyle = (css) => `<style>${css}\nhtml, body { height: auto; } body { display: block; overflow: auto; padding: 0; } #reader-body { overflow: visible; }</style>`;

// An HTML page runs with no access to Deck, so its files go inside it.
export const embed = (text, files = {}) => text.replace(/((?:src|before|after|poster)\s*=\s*["'])(?:\.\/)?media\/([^"'/\\]+)/gi, (all, start, name) => {
  try { return Object.hasOwn(files, decodeURIComponent(name)) ? start + files[decodeURIComponent(name)] : all; } catch { return all; }
});
