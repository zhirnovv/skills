// The reading order is shared. Acknowledgements live in this browser,
// scoped to exactly the version the reader saw.
export const kind = item => item.label || (item.kind === 'html' ? 'HTML' : 'Markdown');
export const done = (item, marks) => marks[item.name] === item.revision && item.revision != null;

export function visible(items, marks, {inbox, filter, query}) {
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

export function connections(items, name) {
  const byName = new Map(items.map(item => [item.name, item]));
  const outgoing = new Set(byName.get(name)?.links);
  outgoing.delete(name);
  const related = [...outgoing].map(target => byName.get(target)).filter(Boolean);
  const incoming = items.filter(item => item.name !== name && item.links?.includes(name));
  return {related, incoming, count: new Set([...related, ...incoming]).size};
}
