// The reading order is shared. Acknowledgements live in this browser,
// scoped to exactly the version the reader saw.
export const kind = item => item.status ? (item.status === 'open' ? 'Open question' : 'Answered question') :
  item.label || (item.kind === 'html' ? 'HTML' : 'Markdown');
export const done = (item, marks) => item.status ? item.status === 'answered' :
  marks[item.name] === item.revision && item.revision != null;

export function visible(items, marks, {inbox, filter, query, guide}) {
  if (guide) return items.filter(item => item.step);
  const term = query.trim().toLowerCase();
  return items.filter(item => (!inbox || !done(item, marks)) &&
    (!filter || filter === kind(item)) &&
    [item.title, item.name, kind(item)].some(text => text.toLowerCase().includes(term)));
}

export function neighbors(items, name) {
  const index = items.findIndex(item => item.name === name);
  return { index, prev: items[index - 1], next: items[index + 1] };
}

// Resolve sibling references only. The reader always navigates by an
// existing artifact name, never by a document-supplied URL.
export function sibling(url) {
  if (typeof url !== 'string' || /[?#]/.test(url)) return null;
  let name;
  try { name = decodeURIComponent(url.replace(/^\.\//, '')); }
  catch { return null; }
  return name && !name.startsWith('.') && !/[/\\:\x00-\x1f\x7f]/.test(name) &&
    /\.(md|html)$/i.test(name) ? name : null;
}

// A file elsewhere in the repo, such as a shared knowledge note.
// Returns '/' + its path from the root, resolved against the page linking to
// it. The slash keeps it apart from artifact names.
export function repoFile(url, from = '') {
  if (typeof url !== 'string' || /^[a-z][a-z0-9+.-]*:|^\/|[?#]/i.test(url)) return null;
  let path;
  try { path = decodeURIComponent(url); }
  catch { return null; }
  if (!/[./]/.test(path) || /[\\:\x00-\x1f\x7f]/.test(path)) return null;
  const parts = from.startsWith('/') ? from.slice(1).split('/').slice(0, -1) : ['project', 'materials'];
  for (const part of path.split('/')) {
    if (part === '..') { if (!parts.pop()) return null; }
    else if (part && part !== '.') parts.push(part);
  }
  return parts.some(part => part.startsWith('.')) ? null : '/' + parts.join('/');
}

// A link to code: a repo file and the #name in it. Files under project/ are
// pages or their leftovers, not code. {path, at} or null.
export function codeRef(url, from) {
  if (typeof url !== 'string') return null;
  const [file, at = '', more] = url.split('#');
  const path = more === undefined && repoFile(file, from);
  if (!path || /\.md$/i.test(path) || path.startsWith('/project/') || path.endsWith('/')) return null;
  try { return { path: path.slice(1), at: decodeURIComponent(at) }; }
  catch { return null; }
}

export const noteTitle = path => path.split('/').pop().replace(/\.md$/i, '').replaceAll('-', ' ');

export function connections(items, name) {
  const byName = new Map(items.map(item => [item.name, item]));
  const outgoing = new Set(byName.get(name)?.links);
  outgoing.delete(name);
  const related = [...outgoing].map(target => byName.get(target)).filter(Boolean);
  const incoming = items.filter(item => item.name !== name && item.links?.includes(name));
  return {related, incoming, count: new Set([...related, ...incoming]).size};
}
