// Paths always refer to the selected Git snapshot. A trailing slash on
// folder keys keeps file ↔ directory replacements unambiguous.
export const parent = (path) => path.slice(0, path.replace(/\/$/, '').lastIndexOf('/') + 1);
export const name = (path) => path.slice(parent(path).length);
export const moved = (f) => f.status === 'renamed' && f.oldPath !== f.path;

export function hierarchy(files, paths = [], scope = 'changes', annotations = new Map()) {
  const entries = new Map();
  function add(key) {
    if (entries.has(key)) return entries.get(key);
    const dir = !key || key.endsWith('/');
    const node = { key, dir, count: 0, children: [], note: annotations.get(key) || '', newSide: false };
    entries.set(key, node);
    if (key) add(parent(key)).children.push(node);
    return node;
  }
  const root = add('');
  const neighbours = new Set();
  for (const meta of files) {
    const node = add(meta.path);
    node.meta = meta;
    neighbours.add(parent(meta.path));
    if (moved(meta)) neighbours.add(parent(meta.oldPath));
    for (let p = node; p; p = p.key && entries.get(parent(p.key))) {
      p.count++;
      if (meta.status !== 'deleted') p.newSide = true;
    }
  }
  if (scope !== 'changes') {
    for (const path of paths) {
      if (scope === 'neighbours' && !neighbours.has(parent(path))) continue;
      let n = add(path);
      while (n && !n.newSide) {
        n.newSide = true;
        n = entries.get(parent(n.key));
      }
    }
  }
  const order = new Intl.Collator(undefined, { numeric: true });
  for (const n of entries.values()) {
    n.children.sort((a, b) => Number(b.dir) - Number(a.dir) || order.compare(a.key, b.key));
  }
  return { root, entries };
}

export function rowsOf(root, folds, search = '') {
  const q = search.trim().toLowerCase();
  const rows = [];
  function visit(n, depth) {
    const index = rows.length;
    // Large changes start at the first meaningful folder boundary.
    const expand = n.count > 0 && (root.count <= 80 || n.count === root.count);
    const open = n.dir && (q || (folds.get(n.key) ?? expand));
    rows.push({ node: n, depth, open: !!open });
    if (open) for (const child of n.children) visit(child, depth + 1);
    if (q && rows.length === index + 1 &&
        ![n.key, n.note, n.meta?.oldPath].some(v => v?.toLowerCase().includes(q))) rows.pop();
  }
  for (const n of root.children) visit(n, 0);
  return rows;
}

// Optional annotations are ordinary Markdown. Never interpret embedded HTML.
export function notesOf(text) {
  const notes = new Map();
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*[-*]\s+`([^`]+)`\s*(?:—|:|-)\s*(.+)$/);
    if (m) notes.set(m[1], m[2].trim());
  }
  return notes;
}

// A quick outline of declarations, not a language server or a call graph.
const rules = [
  [/\.pyi?$/, /^\s*(?:async\s+)?(?:def|class)\s+[\w]+/],
  [/\.go$/, /^(?:func\s+(?:\([^)]+\)\s+)?|type\s+)\w+/],
  [/\.[cm]?[jt]sx?$/, /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:(?:function\*?|class|interface|type|enum)\s+[\w$]+|(?:const|let)\s+\w+\s*=\s*(?:async\s*)?(?:function|[^;]*=>))/],
  [/\.rs$/, /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|impl|mod)\s+\w+/],
  [/\.(?:rb|rake)$/, /^\s*(?:def|class|module)\s+\w+/],
  [/\.md$/, /^#{1,4}\s+/],
];
export function outline(path, lines) {
  const rule = rules.find(([pattern]) => pattern.test(path))?.[1];
  if (!rule) return [];
  return lines.flatMap((line, i) => rule.test(line)
    ? [{ line: i + 1, text: line.trim().replace(/\s*[{:]\s*$/, '').slice(0, 180) }] : []);
}
