// Moving between commits: the review order, the position the commit bar
// shows, the older / newer steps, the next commit with something to read,
// and the view a page lands on. Pure: no imports, no DOM; node tests in
// tests/commitnav.test.mjs.
//
// order: the ids a review walks, oldest first: the branch's commits (the
// graph's rows reversed: topo order, so a parent always comes before its
// children) and, last, 'worktree' (the uncommitted changes) when the
// worktree is dirty. Review goes older to newer.

export const W = 'worktree';

// rows: the graph's rows, newest first ({id, node?}: the 'worktree' row,
// the commits (with node), then 'base' or 'more').
export function commitOrder(rows) {
  return rows.filter((r) => r.node || r.id === W).map((r) => r.id).reverse();
}

// Where the view sits in order: {lo, hi, n}, 1-based (lo = hi for one
// commit), or null when it is not a commits view of it (from / to: the
// view's ends; null outside commits mode).
export function position(order, from, to) {
  const a = order.indexOf(from), b = order.indexOf(to);
  if (a < 0 || b < 0) return null;
  return { lo: Math.min(a, b) + 1, hi: Math.max(a, b) + 1, n: order.length };
}

// 'lo / n', or 'lo–hi / n' for a range.
export function positionText(p) {
  if (!p) return '';
  return `${p.lo === p.hi ? p.lo : `${p.lo}–${p.hi}`} / ${p.n}`;
}

// The id one step older (dir -1) or newer (dir 1) than the view: from the
// older end going older, from the newer end going newer. Outside a
// commits view, older is the newest node (the review's last step) and
// newer is nothing. null when there is no such step.
export function stepId(order, from, to, dir) {
  const p = position(order, from, to);
  if (!p) return dir < 0 && order.length ? order[order.length - 1] : null;
  const i = dir < 0 ? p.lo - 2 : p.hi;
  return i >= 0 && i < order.length ? order[i] : null;
}

// The view and its neighbours as the Timeline lists them: newest first, under
// ALL (the whole branch). At most n, the view among them (HERE), with one on
// each side unless it is at an end. [] when the view is not in order.
export const ALL = 'all';
export const HERE = 'here';
export function around(order, from, to, n = 3) {
  const p = position(order, from, to);
  if (!order.length || (from && !p)) return [];
  const down = order.slice(0, p ? p.lo - 1 : order.length).reverse();
  const up = p ? [ALL, ...order.slice(p.hi).reverse()] : [];
  const rows = [...up, HERE, ...down];
  const start = Math.max(0, Math.min(up.length - 1, rows.length - n));
  return rows.slice(start, start + n);
}

// The next id, older to newer, that has something to read (unread(id)),
// after the view (its newer end), wrapping around to the oldest; never one
// inside the view itself. Outside a commits view: the oldest such id.
// null when there is none.
export function nextUnread(order, unread, from = null, to = null) {
  const p = position(order, from, to);
  if (!p) return order.find((id) => unread(id)) || null;
  const after = order.slice(p.hi), before = order.slice(0, p.lo - 1);
  return [...after, ...before].find((id) => unread(id)) || null;
}

// The view a page opens on when the URL names none: the oldest id with
// something to read, or null (then the whole-branch Worktree view).
export function landing(order, unread) {
  return order.find((id) => unread(id)) || null;
}
