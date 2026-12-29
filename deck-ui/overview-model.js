// The branch overview's links into the code: 'src/a.js#name'. The overview
// itself is project/context.json (deck/context.py has its fields and rules).

export function target(code) {
  const cut = code.indexOf('#');
  const path = cut < 0 ? code : code.slice(0, cut);
  return { path, at: cut < 0 ? '' : code.slice(cut + 1), file: path.slice(path.lastIndexOf('/') + 1) };
}

// How the free text of an older context opens, the closest it has to a summary.
export const opening = (text) => text.replace(/^#.*$/gm, '').trim().split(/\n\s*\n/)[0];

// What comes before the name in a declaration.
const LEAD = /^(?:(?:export|default|declare|async|function\*?|class|interface|type|enum|const|let|def|module|struct|trait|impl|mod|fn|pub(?:\([^)]*\))?|func(?:\s*\([^)]*\))?|#+)\s+)*/;

// The line a link's name means in a file's lines, or 0: where it is declared
// (symbols: structure-model.outline), else its first use. A name keeps its place when the code above it changes.
export function lineOf(at, lines, symbols = []) {
  if (!at) return 0;
  const word = new RegExp('(?<![\\w$-])' + at.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w$-])');
  return symbols.find((s) => s.text.replace(LEAD, '').search(word) === 0)?.line ||
    symbols.find((s) => word.test(s.text))?.line || lines.findIndex((l) => word.test(l)) + 1;
}

// How many commits are newer than the overview (its file's time, seconds).
export const newer = (nodes, updated) => (updated ? nodes.filter((n) => Date.parse(n.date) > updated * 1000).length : 0);
