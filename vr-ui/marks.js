// Writing viewed marks: the seen map changes at once (the page re-derives
// from it synchronously), and the POST /api/viewed follows on one chain,
// so the server records toggles in click order. Until the server answers,
// a toggled key is pending: what arrives meanwhile (an event, a reload)
// does not overwrite it, but the latest such entry is held and wins at
// settle when it is later than the write. A failed write reverts the keys
// no later toggle has taken over, and emits 'seen-reverted' (files.js
// re-derives). A write queued when the view resets (a worktree switch)
// is still sent: the history is the repo's, and the body names its
// worktree; its answer then only feeds the new view's seen map.

import { post } from './api.js';
import { S, emit, advanceViewed } from './state.js';
import { seenKey, chunkKeys, ingest, settled } from './review.js';
import { toastError } from './toast.js';

// Above any n the server hands out, until the real one arrives.
const LOCAL_N = 1e15;

let chain = Promise.resolve();

// The current view as POST /api/viewed's view (its ctx; only the mode and
// the commit ends).
export function currentView() {
  const d = S.diff;
  const mode = (d && d.mode) || S.mode;
  if (mode !== 'commits') return { mode };
  return { mode, from: (d && d.from) || S.from, to: (d && d.to) || S.to };
}

// Mark (mark true) or unmark keys [{path, pid, unit}] (deduped). Returns
// the keys' previous {on, n} by seenKey (an Undo re-marks those that were on).
export function writeKeys(keys, mark, view = currentView(), { implied = false } = {}) {
  const token = {};
  const prev = new Map();
  for (const k of keys) {
    const id = seenKey(k.path, k.pid);
    if (!prev.has(id)) prev.set(id, S.seen.get(id) || null);
    S.seen.set(id, { on: mark, n: LOCAL_N + ++S.opSeq });
    S.pendingSeen.set(id, token);
  }
  if (!keys.length) return prev;
  const epoch = S.viewEpoch;
  const wt = S.wt;
  // The i-th key's n in the server's answer r ({n0, rev, n}): keys go out
  // deduped; should its count differ, each gets rev, which no earlier
  // event exceeds.
  const nOf = (ks, r, i) => (r.n === ks.length ? r.n0 + i : r.rev);
  // r: the answer; null: the write failed.
  const settle = (ks, r) => {
    ks.forEach((k, i) => {
      const id = seenKey(k.path, k.pid);
      if (S.pendingSeen.get(id) !== token) return; // a later toggle took it over
      S.pendingSeen.delete(id);
      const held = S.heldSeen.get(id);
      S.heldSeen.delete(id);
      if (r) S.seen.set(id, settled({ on: mark, n: nOf(ks, r, i) }, held));
      else if (held || prev.get(id)) S.seen.set(id, held || prev.get(id));
      else S.seen.delete(id);
    });
  };
  // The view was reset while the write was out: the new view's seen map
  // may predate it, so the write's keys go in like any server entry.
  const landed = (ks, r) => {
    ingest(S.seen, ks.map((k, i) => ({ path: k.path, pid: k.pid, on: mark, n: nOf(ks, r, i) })),
      S.pendingSeen, S.heldSeen);
    emit('seen-reverted'); // re-derive
  };
  chain = chain.then(async () => {
    const chunks = chunkKeys(keys);
    for (let c = 0; c < chunks.length; c++) {
      let r;
      try {
        r = await post('/api/viewed', { wt, mark, client: S.client, keys: chunks[c], view, implied: implied || undefined });
      } catch (e) {
        if (S.viewEpoch === epoch) {
          for (const rest of chunks.slice(c)) settle(rest, null);
          emit('seen-reverted');
        }
        toastError('Could not save viewed', e, { key: 'viewed-save' });
        return;
      }
      if (S.viewEpoch === epoch) settle(chunks[c], r);
      else landed(chunks[c], r);
      // A gap (an event before n0 not here yet) leaves viewedRev: the
      // stream brings it, or this write's own event says so (live.js).
      advanceViewed(r.n0, r.rev || 0);
    }
  });
  return prev;
}
