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
