// The commit graph's geometry and ancestry, without the DOM (node-testable:
// deck-ui/tests/graphlayout.test.mjs). graph.js draws what layout() returns.
//
// rows: newest first, each {id, parents: [id]}: an optional
// {id: 'worktree', parents: [head]}, the commits in topo order, then
// {id: 'base', parents: []} or, when the graph was cut, {id: 'more',
// parents: []}. The caller maps the merge-base sha to 'base'. A parent
// that is not a row is outside the graph: its line is a short stub.

// The lanes, git log --graph style: each row's node sits in a column
// (lane); a lane carries the id it expects next down the page. A node takes
// the lane expecting it (the leftmost, when several do: the others
// converge on it), else the first free one. Its first parent keeps its
// lane (two tips of one parent each keep theirs until the parent's row);
// other parents get the first free lane right of it, or join the lane
// already expecting them. Lanes are never shifted, so a column is a
// column all the way down; freed lanes are reused.
//
// Each row's segments lie within the row: x in lanes, y in [0, 1] (0 the
// row's top, .5 its node, 1 its bottom), so every row draws its own SVG.
// {x1, y1, x2, y2, stub?}: a pass-through (j,0)->(j,1), a lane converging
// on the node (j,0)->(col,.5), a parent line (col,.5)->(k,1), a stub
// (col,.5)->(k,1) to a parent outside the rows.
export function layout(rows) {
  const ids = new Set(rows.map((r) => r.id));
  const lanes = []; // lane -> id it expects, or null
  let width = 0;
  const out = [];
  for (const r of rows) {
    let col = lanes.indexOf(r.id);
    if (col < 0) {
      col = lanes.indexOf(null);
      if (col < 0) col = lanes.length;
      lanes[col] = null;
    }
    const segs = [];
    for (let j = 0; j < lanes.length; j++) {
      const want = lanes[j];
      if (want == null) continue;
      if (want === r.id) segs.push({ x1: j, y1: 0, x2: col, y2: 0.5 });
      else segs.push({ x1: j, y1: 0, x2: j, y2: 1 });
    }
    for (let j = 0; j < lanes.length; j++) if (lanes[j] === r.id) lanes[j] = null;
    (r.parents || []).forEach((p, i) => {
      if (!ids.has(p)) {
        // Outside the rows: a stub, straight down from a first parent,
        // else towards the lane a parent would have had.
        const k = i === 0 ? col : freeLane(lanes, col);
        segs.push({ x1: col, y1: 0.5, x2: k, y2: 1, stub: true });
        if (k >= lanes.length) lanes[k] = null;
        return;
      }
      // A first parent keeps the node's lane even when another lane
      // expects it too (both then converge on its row, as git draws a
      // fork); another parent joins the lane already expecting it.
      const at = lanes.indexOf(p);
      if (at >= 0 && i > 0) {
        segs.push({ x1: col, y1: 0.5, x2: at, y2: 1 });
        return;
      }
      const k = i === 0 ? col : freeLane(lanes, col);
      lanes[k] = p;
      segs.push({ x1: col, y1: 0.5, x2: k, y2: 1 });
    });
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
    for (const s of segs) width = Math.max(width, s.x1 + 1, s.x2 + 1);
    width = Math.max(width, col + 1);
    out.push({ id: r.id, col, segs });
  }
  return { width, rows: out };
}

// The first free lane right of col, else a new one.
function freeLane(lanes, col) {
  for (let k = col + 1; k < lanes.length; k++) if (lanes[k] == null) return k;
  return Math.max(lanes.length, col + 1);
}

// byId: Map id -> {parents}. Every id reachable from id through parents
// among byId's rows, id itself included (an unknown parent is included
// but not walked).
export function ancestors(byId, id) {
  const seen = new Set();
  const todo = [id];
  while (todo.length) {
    const x = todo.pop();
    if (seen.has(x)) continue;
    seen.add(x);
    const r = byId.get(x);
    if (r) for (const p of r.parents || []) if (!seen.has(p)) todo.push(p);
  }
  return seen;
}

// a is b or an ancestor of b.
export function isAncestor(byId, a, b) {
  return ancestors(byId, b).has(a);
}

// The two ends of a range, older..newer along ancestry ({from, to}), or
// null when neither contains the other (siblings: a range would have to
// guess what to leave out). The worktree row's parent is HEAD, so it is
// newer than every commit of the branch.
export function orderPair(byId, a, b) {
  if (isAncestor(byId, a, b)) return { from: a, to: b };
  if (isAncestor(byId, b, a)) return { from: b, to: a };
  return null;
}

// The rows a commits view from..to shows the changes of: what `to`
// reaches and from's first parent does not (git rev-list to ^from^), as
// the server diffs parent1(from)..to. One merge (from == to) holds its
// side lane; a root commit's from has no parent, so everything to reaches.
export function rangeIds(byId, from, to) {
  const r = byId.get(from);
  const p1 = r && r.parents && r.parents[0];
  const out = ancestors(byId, to);
  if (p1 != null) for (const x of ancestors(byId, p1)) out.delete(x);
  if (!byId.has(from)) out.clear();
  return out;
}
