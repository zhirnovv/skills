// Thread actions that talk to the server.

import { get, post } from './api.js';
import { plural } from './dom.js';
import { S } from './state.js';
import { toast, toastError } from './toast.js';
import { whyNot, whyPinsHeld, repinPick, whyNotPick, KIND_LABEL } from './model.js';
import { idList, locText } from './fmt.js';
import { turnText } from './chips.js';
import { closeDraft, draftText } from './composer.js';
import { loadThreads } from './data.js';
import { setTip } from './tooltip.js';
import { renderPanel, card } from './panel.js';

// What a Card may do (card.js knows nothing else of the app).
export const cardCtx = {
  mode: () => S.mode,
  async act(tid, op, body) {
    // The thread acted on stays in the list even when it leaves the filter
    // (resolved under Open, replied to under My turn) until you move on.
    if (S.stickyThread !== tid) {
      S.stickyThread = tid;
      S.stickyTop = false;
    }
    const th = await post(`/api/threads/${tid}/${op}`, { wt: S.wt, ...body }, { target: S.diff && S.diff.target });
    // Re-list so anchors resolve against the diff's base too; SSE also fires.
    await loadThreads();
    return th;
  },
  // A file's lines at rev (the card's 'now' excerpt slices its window).
  async fetchFile(rev, path) {
    const d = await get('/api/file', { wt: S.wt, rev, path });
    return d.text.replace(/\r\n?/g, '\n').split('\n');
  },
  resolve: (tid, kind, opts) => resolveThread(tid, kind, opts),
  reopen: (tid) => reopenThread(tid),
  op: (tid, op, body, okMsg) => threadOp(tid, op, body, okMsg),
  pick: (th) => repinPick(S, th),
  whyNotPick: (th) => whyNotPick(S, th),
  repinTo: (tid, pick) => repinToPick(tid, pick),
};

// A thread action from a key: toasts why it doesn't apply now
// (model.whyNot, from the server's th.can), else runs it. The card's
// buttons show the same sentence as their tooltip.
export function threadAction(t, name, run) {
  const why = whyNot(t, name);
  return why ? toast(why) : run();
}

// Repin to lines picked in the diff (model.repinPick: the draft's range).
// The draft only stood for the selection: it closes unless it has text.
export async function repinToPick(tid, pick) {
  const ok = await threadOp(tid, 'repin', pick, `${tid} repinned to ${locText(pick)}`);
  if (ok && !draftText().trim()) closeDraft();
  return ok;
}

// What each thread op does, for 'Could not <verb> T-005: <reason>'.
const OP_VERB = { reply: 'reply on', resolve: 'resolve', discard: 'clear', reopen: 'reopen', sent: 'send', repin: 'repin' };

// A server reason that names the thread ('T-043 is already resolved') reads
// 'it is already resolved' after 'Could not resolve T-043: '.
function reasonFor(tid, msg) {
  return msg.startsWith(`${tid} `) ? `it ${msg.slice(tid.length + 1)}` : msg;
}

// Toasts how a card request ended: okMsg (and action) on success, the
// error on failure ('Could not <verb> T-005: <reason>'; reason overrides
// the card's error), since the card may be off screen; nothing when the
// card ignored it (another request in flight). Returns ok.
function report(c, ok, okMsg, action, op, reason) {
  if (ok) toast(okMsg, 'ok', action, { key: c.tid });
  else if (ok === false) {
    toastError(`Could not ${OP_VERB[op] || op} ${c.tid}`, reason || reasonFor(c.tid, (c.err && c.err.msg) || 'the request failed'), { key: c.tid });
  }
  return ok;
}

// One thread op through its card. True on success, false on failure, null
// when ignored (card.act).
export async function threadOp(tid, op, body, okMsg, action) {
  const c = card(tid);
  return report(c, await c.act(op, body), okMsg, action, op);
}

// Why a resolve was refused when someone else resolved the thread first
// (409): the resolution that stands, from a fresh list ('' when the
// thread is still open, so the server's reason stands).
async function resolvedMeanwhile(c) {
  if (!c.err || c.err.status !== 409) return '';
  await loadThreads();
  const t = S.byId.get(c.tid);
  return t && t.status === 'resolved' ? `it was already resolved (${turnText(t)}).` : '';
}

// Resolve as kind (a KIND_LABEL key; 'discarded' clears it). Mouse and
// keys both come here; opts.draft (the card's Resolve menu only) sends the
// reply box text as the closing comment.
export async function resolveThread(tid, kind, opts) {
  const c = card(tid);
  const ok = await c.resolve(kind, opts);
  const op = kind === 'discarded' ? 'discard' : 'resolve';
  // 'No reason' (manual) says just that it is resolved.
  const how = kind === 'manual' ? '' : `: ${KIND_LABEL[kind] || kind}`;
  return report(c, ok, `${tid} resolved${how}`, { label: 'Reopen', fn: () => reopenThread(tid) }, op,
    ok === false ? await resolvedMeanwhile(c) : '');
}

export function reopenThread(tid) {
  return threadOp(tid, 'reopen', {}, `${tid} reopened`);
}

// --- bulk actions ---------------------------------------------------------------------

// The panel's bulk actions: {name, why(), run()}. why() is '' when the
// action applies now, else the sentence its button shows as tooltip and
// run() toasts. Each runs one at a time: a second click or key while one
// is in flight is ignored, and its button stays disabled until it ends
// (bindAction reads busy()).
const inFlight = new Set();
export const busy = (name) => inFlight.has(name);

function bulk(name, why, fn) {
  const d = {
    name,
    why,
    async run() {
      if (inFlight.has(name)) return;
      const no = why();
      if (no) return toast(no);
      inFlight.add(name);
      renderPanel();
      try {
        return await fn();
      } finally {
        inFlight.delete(name);
        renderPanel();
      }
    },
  };
  return d;
}

// A bulk action's button: disabled while it runs or doesn't apply, its
// tooltip's line why not (else tip; tooltip.setTip).
export function bindAction(btn, d, tip) {
  const why = d.why();
  btn.disabled = busy(d.name) || !!why;
  setTip(btn, why || tip);
  return btn;
}

const pinsHeld = () => whyPinsHeld(S);

// Each thread in list through fn; one toast for the successes (label(n))
// and one for the failures (what, the reasons by thread).
async function eachThread(list, fn, label, what) {
  const failed = [];
  let done = 0;
  for (const t of list) {
    try {
      await fn(t);
      done++;
    } catch (e) {
      failed.push(`${t.id}: ${e.message}`);
    }
  }
  if (done) toast(label(done), 'ok');
  if (failed.length) toastError(what, failed.join('; '));
}

// What the bulk actions say when they find nothing to do: one style
// (an info toast, a sentence) for Space s and Space u alike.
const NOTHING = {
  send: 'Nothing to send.',
  repin: 'Nothing to repin.',
};

// Send every thread can.send allows (the server sends each once anyway).
export const SEND = bulk('send', () => '', async () => {
  try {
    const r = await post('/api/threads/send-open', { wt: S.wt });
    toast(r.sent.length ? `Sent ${idList(r.sent)} to Claude` : NOTHING.send, r.sent.length ? 'ok' : '');
    await loadThreads();
  } catch (e) {
    toastError('Could not send to Claude', e);
  }
});

// Repin every open orphan whose code the server finds unchanged or
// nearly (model.toRepin); nothing else is asked or resolved.
export const REPIN = bulk('repin', pinsHeld, async () => {
  try {
    const { repinned, failed = [] } = await post('/api/threads/repin-auto', { wt: S.wt });
    if (repinned.length || !failed.length) toast(repinned.length ? `Repinned ${idList(repinned)}` : NOTHING.repin, repinned.length ? 'ok' : '');
    for (const f of failed) toastError(`Could not repin ${f.id}`, reasonFor(f.id, String(f.error)), { key: f.id });
  } catch (e) {
    toastError('Could not repin', e);
  }
  await loadThreads();
});

// Clear every lost thread in one request; the toast offers Reopen for
// each cleared.
export const CLEAR = bulk('clear', pinsHeld, async () => {
  try {
    const { cleared } = await post('/api/threads/clear-lost', { wt: S.wt });
    if (cleared.length) toast(`Cleared ${plural(cleared.length, 'lost thread')}`, 'ok', { label: 'Reopen', fn: () => reopenEach(cleared) });
    else toast('Nothing to clear.');
  } catch (e) {
    toastError('Could not clear', e);
  }
  await loadThreads();
});

// Undo of a bulk clear: reopen each.
async function reopenEach(ids) {
  await eachThread(ids.map((id) => ({ id })), (t) => post(`/api/threads/${t.id}/reopen`, { wt: S.wt }),
    (n) => `Reopened ${plural(n, 'thread')}`, 'Could not reopen');
  await loadThreads();
}
