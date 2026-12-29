// Thread actions that talk to the server.

import { setTip } from './dom.js';
import { get, post } from './api.js';
import { S } from './state.js';
import { toast, toastError } from './toast.js';
import { whyPinsHeld, repinPick, whyNotPick } from './model.js';
import { idList, locText } from './fmt.js';
import { closeDraft, draftText } from './composer.js';
import { loadThreads } from './data.js';
import { renderPanel, card } from './panel.js';

// What a Card may do (card.js knows nothing else of the app).
export const cardCtx = {
  mode: () => S.mode,
  async act(tid, op, body) {
    // The thread acted on stays in the list even when it leaves the filter,
    // until you move on.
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
  op: (tid, op, body, okMsg) => threadOp(tid, op, body, okMsg),
  pick: (th) => repinPick(S, th),
  whyNotPick: (th) => whyNotPick(S, th),
  repinTo: (tid, pick) => repinToPick(tid, pick),
};

// Repin to lines picked in the diff (model.repinPick: the draft's range).
// The draft only stood for the selection: it closes unless it has text.
export async function repinToPick(tid, pick) {
  const ok = await threadOp(tid, 'repin', pick, `${tid} repinned to ${locText(pick)}`);
  if (ok && !draftText().trim()) closeDraft();
  return ok;
}

// A server reason that names the thread ('T-043 is broken') reads
// 'it is broken' after 'Could not repin T-043: '.
function reasonFor(tid, msg) {
  return msg.startsWith(`${tid} `) ? `it ${msg.slice(tid.length + 1)}` : msg;
}

// One thread op through its card, with a toast for how it ended, since the
// card may be off screen. True on success, false on failure, null when
// ignored: another is in flight (card.act).
export async function threadOp(tid, op, body, okMsg) {
  const c = card(tid);
  const ok = await c.act(op, body);
  if (ok) toast(okMsg, 'ok', null, { key: tid });
  else if (ok === false) toastError(`Could not ${op} ${tid}`, reasonFor(tid, (c.err && c.err.msg) || 'the request failed'), { key: tid });
  return ok;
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

// What the bulk actions say when they find nothing to do: one style
// (an info toast, a sentence) for the button and the key (P) alike.
const NOTHING = {
  repin: 'Nothing to repin.',
};

// Repin every open orphan whose code the server finds unchanged or
// nearly (model.toRepin).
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
