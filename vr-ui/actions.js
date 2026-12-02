// Thread and job actions that talk to the server.

import { get, post } from './api.js';
import { plural } from './dom.js';
import { S } from './state.js';
import { toast, toastError } from './toast.js';
import { jobFor, whyNot, whyPinsHeld, toTriage, changedToVerify, repinPick, whyNotPick, KIND_LABEL } from './model.js';
import { idList, locText } from './fmt.js';
import { turnText } from './chips.js';
import { closeDraft, draftText } from './composer.js';
import { setCompare } from './controls.js';
import { loadThreads } from './data.js';
import { onJob } from './live.js';
import { renderPanel, card, revealInPanel } from './panel.js';

// What a Card may do (card.js knows nothing else of the app).
export const cardCtx = {
  mode: () => S.mode,
  jobFor: (tid) => jobFor(S, tid),
  stopJob: (id) => stopJob(id),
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
  async ask(tid, mode, force) {
    const job = await post(`/api/threads/${tid}/ask`, { wt: S.wt, mode, force: force || undefined });
    if (job && job.id != null) onJob({ type: 'job', job });
  },
  // A file's lines at rev (the card's 'now' excerpt slices its window).
  async fetchFile(rev, path) {
    const d = await get('/api/file', { wt: S.wt, rev, path });
    return d.text.replace(/\r\n?/g, '\n').split('\n');
  },
  resolve: (tid, kind, opts) => resolveThread(tid, kind, opts),
  reveal: (el) => revealInPanel(el),
  reopen: (tid) => reopenThread(tid),
  op: (tid, op, body, okMsg) => threadOp(tid, op, body, okMsg),
  showSince: () => setCompare('since'),
  since: () => S.since,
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

// Ask Claude in mode through the thread's card (which shows a refusal in
// view, with 'Fix anyway' for the dirty-file guard); toasts as threadOp.
export async function askThread(tid, mode, force) {
  const c = card(tid);
  return report(c, await c.ask(mode, force), `Asked Claude to ${mode} ${tid}`, null, `ask Claude to ${mode}`);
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

// The answer says it is stopping (or stopped, if it was queued): draw that
// at once rather than wait for the stream.
export async function stopJob(id) {
  try {
    const j = await post(`/api/jobs/${encodeURIComponent(id)}/stop`, { wt: S.wt });
    if (j && j.id != null) onJob({ type: 'job', job: j });
  } catch (e) {
    toastError('Could not stop the job', e);
  }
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
// tooltip why not (else tip).
export function bindAction(btn, d, tip) {
  const why = d.why();
  btn.disabled = busy(d.name) || !!why;
  btn.title = why || tip;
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

// One ask job per thread.
function askEach(list, mode, label) {
  return eachThread(list, (t) => cardCtx.ask(t.id, mode), label, `Could not ask Claude to ${mode}`);
}

// What the bulk actions say when they find nothing to do: one style
// (an info toast, a sentence) for Space s, Space u and Space a alike.
const NOTHING = {
  send: 'Nothing to send.',
  update: 'Nothing to update: no thread needs repinning or triage.',
  verify: 'No changed threads to verify.',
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

// The update: repin what needs no judgement, then one triage job per
// orphan or lost thread left. Resolving stays a separate, later step
// (Verify changed).
export const UPDATE = bulk('update', pinsHeld, async () => {
  let repinned;
  try {
    repinned = (await post('/api/threads/repin-auto', { wt: S.wt })).repinned;
    if (repinned.length) toast(`Repinned ${idList(repinned)}`, 'ok');
    await loadThreads();
  } catch (e) {
    return toastError('Could not repin', e);
  }
  const triage = toTriage(S);
  if (!repinned.length && !triage.length) return toast(NOTHING.update);
  await askEach(triage, 'triage', (n) => `Asked Claude about ${plural(n, 'unpinned thread')}`);
});

// Clear every lost thread in one request (the server skips one with a
// run on its way); the toast offers Reopen for each cleared.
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

// One verify job per changed thread. Claude resolves those the new code
// addresses and replies on the rest; the runner runs them one at a time.
export const VERIFY = bulk('verify', pinsHeld, async () => {
  const list = changedToVerify(S);
  if (!list.length) return toast(NOTHING.verify);
  await askEach(list, 'verify', (n) => `Asked Claude to verify ${plural(n, 'thread')}`);
});
