// Viewed state derived in the page, without the DOM (node-testable:
// deck-ui/tests/review.test.mjs). The server sends each file's `review`
// (/api/diff, /api/viewed) and each graph unit's state (/api/graph); the
// page keeps the last event of every key it knows in a seen map and
// derives file and commit states from it, so a mark here or in another tab
// re-derives them without a fetch. DESIGN.md, "Viewed follows the change", has the rules.
//
// A key is (path, pid): one file's change, identified by its patch-id.
// seen: Map seenKey -> {on, n}: the key's last event (mark: on), n its
// place in the repo's viewed history (0: never touched). A local toggle
// not yet confirmed holds an n above any server n (files.js).

export const seenKey = (path, pid) => path + '\0' + pid;

const rec = (seen, k) => seen.get(seenKey(k.path, k.pid));
const isOn = (seen, k) => {
  const r = rec(seen, k);
  return r ? !!r.on : !!k.seen;
};
const lastN = (seen, k) => {
  const r = rec(seen, k);
  return r ? r.n || 0 : k.n || 0;
};

// A piece (or graph unit) is read when its own key is on, or the key it is
// an alias of (via: a rebase that only moved its context).
export function pieceSeen(seen, p) {
  return isOn(seen, p) || (!!p.via && isOn(seen, p.via));
}

// The keys a mark (or unmark) of a file writes: its own key and every
// piece's (and, in a view without pieces, every covered unit's: covers);
// an unmark also clears each piece's via key, so the piece reads unread
// after it. Deduped by key, the entry naming a unit winning (the server
// dedupes the same way). [{path, pid, unit}] (unit null: a whole-view key).
export function keysOf(review, path, { unmark = false } = {}) {
  if (!review || !review.pid) return [];
  const out = [];
  add(out, { path, pid: review.pid, unit: review.unit || null });
  for (const p of [...(review.pieces || []), ...(review.covers || [])]) {
    add(out, { path: p.path, pid: p.pid, unit: p.unit || null });
    if (unmark && p.via) add(out, { path: p.via.path, pid: p.via.pid, unit: null });
  }
  return dedupe(out);
}

// Commit units to re-mark as their commit's (implied): read (their key is
// on here) but never marked from that commit (adopt, from the server: e.g.
// reviewed uncommitted, then committed), so a rebased or amended version
// of the commit finds them. [{path, pid, unit}]
export function adoptKeys(units, seen, uid = null) {
  const out = [];
  for (const u of units || []) {
    const unit = uid || u.unit;
    if (u.adopt && unit && unit !== 'worktree' && isOn(seen, u)) add(out, { path: u.path, pid: u.pid, unit });
  }
  return out;
}

// Graph unit keys of one node (uid: its sha, or 'worktree').
export function keysOfUnits(units, uid, { unmark = false } = {}) {
  const out = [];
  for (const u of units || []) {
    add(out, { path: u.path, pid: u.pid, unit: uid });
    if (unmark && u.via) add(out, { path: u.via.path, pid: u.via.pid, unit: null });
  }
  return dedupe(out);
}

function add(out, k) {
  if (k.path && k.pid) out.push(k);
}

// Keys in first-seen order, one per (path, pid), a unit-bearing entry
// replacing a unit-less one in place.
export function dedupe(keys) {
  const at = new Map();
  const out = [];
  for (const k of keys) {
    const id = seenKey(k.path, k.pid);
    const i = at.get(id);
    if (i == null) {
      at.set(id, out.length);
      out.push(k);
    } else if (k.unit && !out[i].unit) {
      out[i] = k;
    }
  }
  return out;
}

// A file's state in its view, from its review and the seen map:
// viewed (every piece read, or its own key marked after every unread
// piece's last event: ownWins), changed (not viewed, and an unread piece
// was read before at another version: rb), partly (some pieces read),
// unread, or none (no pid: it can't be marked). k of n pieces read;
// uncovered: the unread pieces of a file viewed through ownWins (the page
// marks them, implied, so the graph agrees).
export function fileState(review, path, seen) {
  if (!review || !review.pid) return { state: 'none', k: 0, n: 0, ownWins: false, uncovered: [] };
  const own = { path, pid: review.pid, seen: review.seen, n: review.n };
  const P = review.pieces && review.pieces.length ? review.pieces : null;
  let n, k, viewed, ownWins = false, rbAny, uncovered = [];
  if (!P) {
    n = 1;
    k = isOn(seen, own) ? 1 : 0;
    viewed = k === 1;
    rbAny = !!review.rb;
  } else {
    const unseen = P.filter((p) => !pieceSeen(seen, p));
    n = P.length;
    k = n - unseen.length;
    const maxN = Math.max(0, ...unseen.map((p) => lastN(seen, p)));
    ownWins = isOn(seen, own) && lastN(seen, own) > maxN;
    viewed = k === n || ownWins;
    rbAny = unseen.some((p) => !!p.rb);
    if (ownWins && k < n) uncovered = unseen;
  }
  let state = 'unread';
  if (viewed) state = 'viewed';
  else if (rbAny) state = 'changed';
  else if (k > 0) state = 'partly';
  return { state, k, n, ownWins, uncovered };
}

// A commit node's state from its units (/api/graph): unknown (units null:
// a merge deck can't split), empty (no units: a clean merge, an empty
// commit), read (every unit), changed (an unread unit was read at another
// version), partly, unread. k of n units read.
export function nodeState(units, seen) {
  if (units == null) return { state: 'unknown', k: 0, n: 0 };
  if (!units.length) return { state: 'empty', k: 0, n: 0 };
  const unseen = units.filter((u) => !pieceSeen(seen, u));
  const n = units.length, k = n - unseen.length;
  let state = 'unread';
  if (k === n) state = 'read';
  else if (unseen.some((u) => !!u.rb)) state = 'changed';
  else if (k > 0) state = 'partly';
  return { state, k, n };
}

// Read in aggregates (]u skips it): read, empty and unknown.
export const nodeDone = (st) => st.state === 'read' || st.state === 'empty' || st.state === 'unknown';

// The seen-map entries a review carries: own key, pieces, via keys.
export function reviewEntries(review, path) {
  if (!review || !review.pid) return [];
  const out = [{ path, pid: review.pid, on: !!review.seen, n: review.n || 0 }];
  out.push(...unitEntries(review.pieces), ...unitEntries(review.covers));
  return out;
}

// The entries of graph units or pieces (and their via keys, which are on).
export function unitEntries(units) {
  const out = [];
  for (const u of units || []) {
    out.push({ path: u.path, pid: u.pid, on: !!u.seen, n: u.n || 0 });
    if (u.via) out.push({ path: u.via.path, pid: u.via.pid, on: true, n: u.via.n || 0 });
  }
  return out;
}

// Fold entries ({path, pid, on, n}) into seen: an entry replaces the held
// one when its n is at least as large (the history only grows). A key with
// a local toggle in flight (pending) keeps the local value; the latest
// entry that came meanwhile waits in held (seenKey -> {on, n}), and
// settling the toggle keeps it when it is later than the toggle's write.
export function ingest(seen, entries, pending, held = null) {
  for (const e of entries) {
    const id = seenKey(e.path, e.pid);
    const v = { on: !!e.on, n: e.n || 0 };
    if (pending && pending.has(id)) {
      const h = held && held.get(id);
      if (held && (!h || v.n >= h.n)) held.set(id, v);
      continue;
    }
    const cur = seen.get(id);
    if (!cur || v.n >= (cur.n || 0)) seen.set(id, v);
  }
}

// A changed/viewed event's keys ([[path, pid, op]]), the i-th at n = from + i.
export function applyEvent(seen, ev, pending, held = null) {
  const entries = (ev.keys || []).map(([path, pid, op], i) => ({ path, pid, on: op === 'mark', n: ev.from + i }));
  ingest(seen, entries, pending, held);
}

// What a settled toggle leaves in seen: its own write ({on, n}), unless
// an entry held while it was pending is later.
export function settled(own, held) {
  return held && own && held.n > own.n ? held : own;
}

// One write of many keys as POST bodies under the server's limits: at
// most maxKeys keys and about maxBytes of JSON each.
export function chunkKeys(keys, maxKeys = 2000, maxBytes = 512 * 1024) {
  const out = [];
  const enc = new TextEncoder();
  let cur = [], bytes = 0;
  for (const k of keys) {
    const b = enc.encode(JSON.stringify(k)).length + 1;
    if (cur.length && (cur.length >= maxKeys || bytes + b > maxBytes)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(k);
    bytes += b;
  }
  if (cur.length) out.push(cur);
  return out;
}
