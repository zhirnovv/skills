// Domain rules over threads and jobs. No DOM.

import { idList, baseName } from './fmt.js';

// --- pins: pinned / outdated / orphan / lost (server: vr/pin.py) ------------------

export function pinOf(t) {
  return (t && !t.broken && t.pin && t.pin.pin) || 'pinned';
}

export function isUnpinned(t) {
  return !t.broken && t.status === 'open' && pinOf(t) !== 'pinned';
}

export const PIN_TEXT = {
  outdated: ['outdated', 'Its lines changed after the comment'],
  orphan: ['orphan', 'Its commit left the branch (rebase or amend); the code is still there'],
  lost: ['lost', 'Its commit left the branch and the code is not found'],
};

// --- repo state: a rebase or merge stopped half way (server: gitx.repo_state) -----

const OP_TEXT = { rebase: 'Rebase', am: 'git am', merge: 'Merge', 'cherry-pick': 'Cherry-pick', revert: 'Revert' };

// The operation stopped in this worktree, in words ('' when none):
// 'Rebase of feature/x in progress · router.go unmerged'.
function repoStateText(S) {
  const rs = S.diff && S.diff.repoState;
  if (!rs) return '';
  const files = (rs.unmerged || []).map(baseName);
  if (rs.op === 'conflict') return files.length ? `${idList(files)} unmerged` : 'Unmerged files';
  const what = `${OP_TEXT[rs.op] || rs.op}${rs.branch ? ` of ${rs.branch}` : ''} in progress`;
  return files.length ? `${what} · ${idList(files)} unmerged` : what;
}

// Why the pin actions (Update, Clear, triage, verify) wait ('' when they
// don't): pin states read mid-rebase or mid-merge are provisional
// (server pin.why_held refuses them too).
export function whyPinsHeld(S) {
  const t = repoStateText(S);
  if (!t) return '';
  return `${t}: pin states are provisional until ${S.diff.repoState.op === 'conflict' ? 'they are resolved' : 'it is finished or aborted'}.`;
}

// --- thread filters -------------------------------------------------------------

export const FILTERS = [
  ['open', 'Open', (t) => t.status === 'open' || t.broken],
  ['mine', 'My turn', (t) => t.status === 'open' && t.waitingOn === 'user'],
  ['unpinned', 'Unpinned', (t) => isUnpinned(t)],
  ['claude', 'By Claude', (t) => t.status === 'resolved' && t.resolution && t.resolution.by === 'claude'],
  ['resolved', 'Resolved', (t) => t.status === 'resolved'],
  ['all', 'All', () => true],
];

function filterFn(S) {
  return (FILTERS.find((x) => x[0] === S.filter) || FILTERS[0])[2];
}

// The thread passes the current filter on its own (no stickiness).
export function inFilter(S, t) {
  return !!t && filterFn(S)(t);
}

// The thread list under the current filter, plus S.stickyThread: the thread
// just acted on (kept in its place until you move on) or opened from
// elsewhere (S.stickyTop: shown first, marked 'outside filter').
export function visibleThreads(S) {
  const fn = filterFn(S);
  const sid = S.stickyThread;
  const st = sid && S.byId.get(sid);
  if (st && S.stickyTop && !fn(st)) return [st, ...S.threads.filter(fn)];
  return S.threads.filter((t) => fn(t) || t === st);
}

// How a resolution reads everywhere: the Resolve menu, the row badge, toasts.
export const KIND_LABEL = {
  'code-change': 'Fixed',
  answered: 'Answered',
  wontfix: "Won't fix",
  manual: 'Resolved',
  discarded: 'Discarded',
};

// --- jobs ---------------------------------------------------------------------------

// A job's state (runner.py): queued, then running, then one end: done,
// failed, or stopped (by the user or the runner's timeout).
const RANK = { queued: 0, running: 1, done: 2, failed: 2, stopped: 2 };
export const jobRank = (j) => RANK[j.state] ?? 0;
export const jobDone = (j) => jobRank(j) === 2;
export const jobActive = (j) => !jobDone(j);
export const jobRunning = (j) => !!j && j.state === 'running';

// The cost Claude Code reports for a run: its own estimate at API
// prices, not a charge (a subscription pays none of it), so it reads
// 'est. $0.23' with COST_NOTE as its tooltip. It arrives with the job's
// end (runner.py), so only a finished card shows it.
export const COST_NOTE = 'Estimated by Claude Code at API prices; not what you are billed';
export function jobCost(j) {
  return typeof j.cost === 'number' ? `est. $${j.cost.toFixed(2)}` : null;
}
export function jobTurns(j) {
  return j.turns != null ? `${j.turns} turn${j.turns === 1 ? '' : 's'}` : null;
}

// S.jobs holds every worktree's jobs (the runner is one queue); thread
// ids repeat across worktrees, so a thread's job is one on S.wt.
export function jobHere(S, j) {
  return !j.wt || j.wt === S.wt;
}

// The latest job for a thread of this worktree.
export function jobFor(S, tid) {
  let last = null;
  for (const j of S.jobs.values()) if (j.thread_id === tid && jobHere(S, j)) last = j;
  return last;
}

// The job queued or running on a thread (null when none).
export function activeJob(S, tid) {
  const j = jobFor(S, tid);
  return j && jobActive(j) ? j : null;
}

// A tool chip as the card draws it: {label, denied} (runner.py marks a
// call the permission rules refused).
export function toolChip(t) {
  if (typeof t === 'string') return { label: t, denied: false };
  const name = t.name || 'tool';
  return { label: t.summary ? `${name} ${t.summary}`.slice(0, 80) : name, denied: !!t.denied };
}

// --- threads --------------------------------------------------------------------------

// The file a thread sits in (null for broken threads, files not in the
// diff, and threads on uncommitted lines in a view of commits, which never
// shows those lines even when it shows the file).
export function fileOfThread(S, th) {
  if (th.broken || (th.anchor && th.anchor.state === 'uncommitted')) return null;
  return S.byPath.get((th.anchor && th.anchor.path) || th.path) || S.byPath.get(th.path) || null;
}

// Where the thread is now: its anchor when resolved, else where it was written.
export function threadLoc(th) {
  const a = th.anchor || {};
  return { path: a.path || th.path, lines: a.lines || th.lines, side: th.side };
}

// Why a thread's card has no code excerpt to switch between As written
// and Now (w): '' when it has one. card.renderCode shows the same cases.
export function whyNoCode(t) {
  if (t.broken) return `${t.id} is a broken file: there is no code to show.`;
  if (t.anchor && t.anchor.binary) return `${t.id} is on a binary file: there is no code excerpt to switch.`;
  return '';
}

// --- thread actions -------------------------------------------------------------------

// Why thread action `name` doesn't apply now ('' when it does): the
// server's sentence in th.can (reply, resolve, discard, send, repin,
// answer, fix, verify, triage), for a button's tooltip and a key's toast.
// Two rules are the page's own: Answer waits on the user's turn (Claude
// answered last; an answer would only restate it), and a refused Fix or
// triage points to the ask that applies instead.
const INSTEAD = { fix: ['answer', 'aa asks for an answer'], triage: ['verify', 'av asks Claude to verify it'] };
export function whyNot(t, name) {
  let why = (t.can && t.can[name])
    || (name === 'answer' && t.waitingOn === 'user' ? `It's your turn on ${t.id}: Claude answered last, so reply first` : '');
  if (!why) return '';
  const alt = INSTEAD[name];
  if (alt && !whyNot(t, alt[0])) why += `; ${alt[1]}`;
  return /[.!?]$/.test(why) ? why : why + '.';
}

// Where p repins a thread with no lines picked: the lines the server
// found (repinTo for an orphan, else where its code is now); null when its
// code is not found. Picked lines go through repinPick.
export function repinLines(t) {
  return (t.pin && (t.pin.repinTo || t.pin.lines)) || null;
}

// Lines picked in the diff that t can be repinned to: sel ({f, side,
// start, end}: the comment draft's range by default, which a drag or a
// click on line numbers opens; visual mode passes its own), on t's side,
// in the Worktree view (repin reads the worktree, and the merge-base for
// the old side). null when they don't fit (whyNotPick says why).
export function repinPick(S, t, sel = S.draft) {
  if (whyNotPick(S, t, sel)) return null;
  const old = t.side === 'old';
  return { path: (old && sel.f.meta.oldPath) || sel.f.meta.path, lines: [sel.start, sel.end] };
}
export function whyNotPick(S, t, sel = S.draft) {
  if (!sel || sel.top || !sel.f || !sel.f.meta) return 'Select lines in the diff first.';
  if (S.mode !== 'worktree') return 'Repinning reads the code as it is now: select the lines in the Worktree view.';
  if (sel.side !== (t.side === 'old' ? 'deletions' : 'additions')) {
    return `${t.id} is on ${t.side === 'old' ? 'deleted (old-side)' : 'new-side'} lines: select ${t.side === 'old' ? 'deleted' : 'new or unchanged'} lines.`;
  }
  return '';
}

// Why p has nothing to repin to, worded for the pin state ('' when it has).
export function whyNoRepin(t) {
  const p = pinOf(t);
  const pick = 'Select the lines in the diff with V, then p pins it there';
  if (p === 'outdated') return `${t.id}: its lines were removed. ${pick}; av asks Claude to verify it; dd clears it.`;
  if (p === 'lost') return `${t.id}: its code is not found. ${pick}; at asks Claude; dd clears it.`;
  return `${t.id}: its code is not found. ${pick}.`;
}

// The comments that say something: a body, and not a repin note. Their
// count and the row's last line include a late reply (one a run wrote
// before the user's newer comment); only the turn skips it, and that is
// store.derive's lastAuthor / waitingOn.
export function saidComments(t) {
  return (t.comments || []).filter((c) => (c.body || '').trim() && !(c.events || []).includes('repin'));
}

export function threadCounts(list) {
  let open = 0, mine = 0;
  for (const t of list) {
    if (t.status !== 'open') continue;
    open++;
    if (t.waitingOn === 'user') mine++;
  }
  return { open, mine, total: list.length };
}

// Orphan and lost threads Claude should place (triage): not repinnable
// without asking, nobody waiting on a job, and Claude didn't answer last
// (it already said what it thinks; store.derive's lastAuthor, where a
// repin note doesn't count). Outdated ones are verify's (changedToVerify).
export function toTriage(S) {
  return S.threads.filter((t) => isUnpinned(t) && pinOf(t) !== 'outdated' && !(pinOf(t) === 'orphan' && t.pin.repinTo)
    && t.lastAuthor !== 'claude' && !activeJob(S, t.id));
}

// Open threads whose code changed since they were written, that Claude hasn't
// already answered last and that have no job queued or running: the ones a
// verify run could resolve.
export function changedToVerify(S) {
  return S.threads.filter((t) => isUnpinned(t) && pinOf(t) === 'outdated' && t.waitingOn !== 'none'
    && t.lastAuthor !== 'claude' && !activeJob(S, t.id));
}

// Lost threads Clear N lost resolves as discarded (the server's
// clear-lost skips one with a run on its way).
export function toClear(S) {
  return S.threads.filter((t) => isUnpinned(t) && pinOf(t) === 'lost' && !activeJob(S, t.id));
}
