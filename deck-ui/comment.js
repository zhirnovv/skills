// What a comment says: Markdown, Deck's own elements (a diagram, a compare)
// and links to pages and code. It is drawn in Deck itself, not in a sandbox
// like a page, so HTML of any other kind stays text (md.js: element).

import { h } from './dom.js';
import { S, emit, codeUrl } from './state.js';
import { renderMarkdown } from './md.js';
import { mediaName, showMedia, useComponents } from './media.js';
import { sibling, codeRef } from './inbox.js';
import './components.js';

const mediaUrl = (name) => '/api/artifacts/media?' + new URLSearchParams({ wt: S.wt, name });

// Where a link goes: {href, go} for a page or a repo file, else null. Paths
// start at the repo root, or as they do in a page (../../src/a.js).
function place(url, label) {
  const page = sibling(url.replace(/^(\.\.\/\.\.\/)?project\/materials\//, ''));
  if (page) return { href: '#artifact=' + encodeURIComponent(page), go: () => emit('open-page', page) };
  const code = codeRef(url, url.startsWith('../') ? undefined : '/x');
  return code && { href: codeUrl(code.path, code.at), go: () => emit('open-code', { ...code, title: label }) };
}

const plain = (e) => !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);

export function commentBody(text) {
  const box = h('div', { class: 'md' }, renderMarkdown(text, {
    tables: true,
    elements: true,
    localLink(url, alt) {
      const file = alt !== undefined && mediaName(url);
      if (alt !== undefined) return file ? showMedia(mediaUrl(file), file, alt) : null;
      const to = place(url);
      return to && h('a', { href: to.href, onclick(e) {
        if (!plain(e)) return;
        e.preventDefault();
        place(url, e.currentTarget.textContent).go();
      } });
    },
  }));
  useComponents(box);
  for (const e of box.querySelectorAll('deck-compare')) {
    for (const side of ['before', 'after']) {
      const file = mediaName(e.getAttribute(side) || '');
      if (file) e.setAttribute(side, mediaUrl(file));
    }
  }
  for (const kind of ['diagram', 'map', 'source', 'trace']) if (box.querySelector('deck-' + kind)) import(`./components/${kind}.js`);
  // A link inside an element, such as a diagram's box.
  box.addEventListener('click', (e) => {
    const a = e.composedPath()[0].closest?.('a[data-artifact]');
    if (!a) return;
    e.preventDefault();
    place(a.getAttribute('href'), a.textContent.replace(/ →$/, ''))?.go();
  });
  return box;
}
