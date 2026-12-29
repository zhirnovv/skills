// Where the view on screen was reached from: each view you open remembers the
// one it replaced (history.state.from, state.js). Pure: no imports, no DOM;
// node tests in tests/trail.test.mjs.

const DEPTH = { commits: 0, structure: 1, code: 2 };
const same = (a, b, keys) => keys.every((k) => (a.get(k) || '') === (b.get(k) || ''));

export function levelOf(p) {
  const view = p.get('view');
  return Object.hasOwn(DEPTH, view) ? view : p.has('mode') ? 'code' : 'commits';
}

// from: {q, did}: the query left, and what was clicked there. now: the query
// on screen. Null when there is nothing worth naming: no earlier view, or a
// deeper one (you went up, and the way back down is the list below).
// name: what sets the earlier view apart (worktree | branch | change | file).
// up: it is a level above, in the same worktree. range: of the same commits. step: plain steps down, which
// the path already shows.
// page: the title of the page that linked here, over the earlier view.
export function cameFrom(from, now) {
  if (!from || typeof from.q !== 'string') return null;
  if (from.page) return { level: null, did: from.did || null, up: false, range: false, name: 'page', step: false, page: from.page };
  const a = new URLSearchParams(from.q), b = new URLSearchParams(now);
  const level = levelOf(a), deeper = DEPTH[level] - DEPTH[levelOf(b)];
  const wt = same(a, b, ['wt']), range = same(a, b, ['base', 'from', 'to']) && (a.get('mode') || 'worktree') === (b.get('mode') || 'worktree');
  if (wt && deeper > 0 && range) return null;
  const did = from.did || null;
  const up = wt && deeper < 0;
  return {
    level, did, up, range,
    name: !wt ? 'worktree' : level === 'commits' ? 'branch' : level === 'structure' || !range ? 'change' : 'file',
    step: up && !did && (level === 'commits' || range),
    wt: a.get('wt') || '', mode: a.get('mode') || 'worktree', from: a.get('from') || a.get('to'), to: a.get('to'),
    file: a.get('file') || '',
  };
}
