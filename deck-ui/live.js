// Live updates: the /api/events stream (threads, git, refs, viewed marks).
// Thread writes by `deck` (an agent, another tab) arrive
// through the threads/ watch; edits to worktree files are not watched, so
// they show on window focus or r (data.js).

import { $ } from './dom.js';
import { S, liveView, advanceViewed, on } from './state.js';
import { loadThreads, refreshDiff, scheduleLog, reviewSoon, refreshWorktrees } from './data.js';
import { applyEvent } from './review.js';
import { syncReview } from './files.js';

// EventSource retries by itself after a dropped connection, but gives up
// for good (readyState CLOSED) on an HTTP error or a wrong content type:
// then reconnect here, backing off up to 30s. The server's watch starts
// afresh per connection, so whatever changed while the stream was down
// is refetched when it opens again.
let es = null;
let lost = false, retryT = null, retryMs = 1000;
// Set when a lost stream opens again: its hello's viewedRev then says
// whether marks were made while it was down.
let reconnected = false;
let tThreads = null, tGit = null;

// Browsers allow six connections per host over HTTP/1.1, shared by every
// tab, and a stream holds one for as long as it is open. So a tab nobody
// is looking at lets go of its stream, and catches up when shown again.
// The pause waits a moment, so flipping between tabs reloads nothing.
const HIDE_MS = 2000;
let paused = false, hideT = null;

function pause() {
  if (!es) return;
  clearTimeout(retryT);
  clearTimeout(dogT);
  es.close();
  es = null;
  paused = true;
}

document.addEventListener('visibilitychange', () => {
  clearTimeout(hideT);
  if (document.hidden) {
    hideT = setTimeout(pause, HIDE_MS);
  } else if (paused) {
    paused = false;
    lost = true; // whatever changed meanwhile is refetched when it opens
    open();
  }
});

// One threads load for a burst of changes.
function threadsSoon() {
  tThreads ??= setTimeout(() => {
    tThreads = null;
    loadThreads();
  }, 250);
}

// Reopen the stream after retryMs, backing off up to 30s.
function scheduleRetry() {
  clearTimeout(retryT);
  retryT = setTimeout(open, retryMs);
  retryMs = Math.min(retryMs * 2, 30000);
}

function connectEvents() {
  lost = false; // a new worktree's stream: the caller loads its data
  retryMs = 1000;
  open();
}

// Refresh: a stream that gave up starts again.
function ensureEvents() {
  if (!es || es.readyState === EventSource.CLOSED) connectEvents();
}

// No stream (the worktree is gone from disk); ensureEvents restarts one.
function closeEvents() {
  clearTimeout(retryT);
  clearTimeout(dogT);
  paused = false;
  if (es) es.close();
  es = null;
  setLive(false, { off: true });
}

// The watchdog: the server sends an event at least every 15 s
// (server.HEARTBEAT pings a quiet stream). A hung server (stopped,
// deadlocked) keeps the connection open and sends nothing, so neither
// onerror nor a retry would ever come: a stream silent for longer than
// two pings, or one that never opens, counts as lost and is reopened,
// backing off as after an error.
const HEARTBEAT_MS = 35000;
let dogT = null;
function feed(src) {
  clearTimeout(dogT);
  dogT = setTimeout(() => {
    if (src !== es) return;
    src.close();
    setLive(false);
    lost = true;
    scheduleRetry();
  }, HEARTBEAT_MS);
}

function open() {
  clearTimeout(retryT);
  if (es) es.close();
  es = null;
  if (document.hidden) { // opened in the background
    clearTimeout(dogT);
    paused = true;
    return;
  }
  const src = (es = new EventSource('/api/events?wt=' + encodeURIComponent(S.wt)));
  feed(src);
  src.onopen = () => {
    if (src !== es) return;
    feed(src);
    setLive(true);
    retryMs = 1000;
    if (lost) {
      reconnected = true;
      resync();
    }
    lost = false;
  };
  src.onerror = () => {
    if (src !== es) return;
    setLive(false);
    lost = true;
    if (src.readyState !== EventSource.CLOSED) return; // it retries by itself
    clearTimeout(dogT); // the retry below takes over
    // An HTTP error: the server may refuse this worktree now (deleted on
    // disk, or a restart for another repo). refreshWorktrees settles that
    // (and the fallback opens its own stream); else retry, backing off.
    refreshWorktrees().then((ok) => {
      if (ok && src === es) scheduleRetry();
    });
  };
  src.onmessage = (m) => {
    if (src !== es) return;
    feed(src);
    onEvent(m);
  };
}

// The diff load reloads the threads against the new diff; asked first
// with the old one, a restarted server would refuse its target.
function resync() {
  // A card error that said the server was unreachable no longer holds.
  for (const c of S.cards.values()) c.clearConnectionError();
  scheduleLog();
  refreshWorktrees();
  if (liveView()) refreshDiff();
  else loadThreads();
}

function onEvent(m) {
  let ev;
  try {
    ev = JSON.parse(m.data);
  } catch {
    return;
  }
  if (ev.wt && S.wt && ev.wt !== S.wt) return;
  if (ev.type === 'hello') {
    // Marks made while the stream was down (a first connect loads it all).
    if (reconnected && ev.viewedRev > S.viewedRev) onViewed({ rev: ev.viewedRev, from: S.viewedRev + 1, keys: null });
    reconnected = false;
  } else if (ev.type === 'changed' && ev.what === 'viewed') {
    onViewed(ev);
  } else if (ev.type === 'changed' && ev.what === 'refs') {
    // A branch, tag or remote moved: the graph's labels (a commit fires
    // git too; the one graph load serves both).
    scheduleLog({ refsOnly: true });
  } else if (ev.type === 'changed' && ev.what === 'threads') {
    threadsSoon();
  } else if (ev.type === 'changed' && ev.what === 'git') {
    // A checkout renames the branch in the picker; an amend can take a
    // picked commit off the log (loadLog says so).
    // (Not pushed back by each event: a busy agent would hold it off.)
    tGit ??= setTimeout(() => {
      tGit = null;
      refreshWorktrees();
      scheduleLog();
      if (liveView()) refreshDiff();
    }, 600);
  }
  // Any other event type is ignored.
}

// A viewed event (the history is repo-wide: every worktree's page gets
// it). This tab's own write is already applied. Keys that follow on from
// what the page holds are applied as they are (no fetch); a gap, or a
// write too large to list its keys, reloads the view's review facts, and
// the graph's 'changed' and alias facts wait for its next load.
function onViewed(ev) {
  if (ev.client && ev.client === S.client) {
    // Its keys are here; events before it may not be (a gap): reload.
    if (advanceViewed(ev.from, ev.rev)) return;
  } else if (ev.keys && ev.from <= S.viewedRev + 1) {
    // (Keys the page already holds at their n change nothing.)
    applyEvent(S.seen, ev, S.pendingSeen, S.heldSeen);
    S.viewedRev = Math.max(S.viewedRev, ev.rev || 0);
    syncReview();
    return;
  }
  if (!(ev.rev > S.viewedRev)) return;
  S.logStale = true;
  reviewSoon();
}

// The dot says whether live updates arrive. Lost (not off: a gone
// worktree turns them off on purpose), the header also says so in words
// once the stream has been down for a moment (a blip that reconnects at
// once shows nothing), and until it is back: typing on goes nowhere
// until then.
let lostT = null;
function setLive(ok, { off = false } = {}) {
  const l = $('#live');
  l.classList.toggle('ok', ok);
  l.title = ok ? 'Live updates connected' : off ? 'Live updates off' : 'Live updates disconnected (retrying)';
  clearTimeout(lostT);
  const note = $('#conn');
  if (ok || off) {
    note.hidden = true;
    return;
  }
  if (note.hidden) lostT = setTimeout(() => { note.hidden = false; }, 2000);
}

// data.js says when: a worktree was picked, a refresh, the worktree is gone.
on('stream', (what) => ({ connect: connectEvents, ensure: ensureEvents, close: closeEvents })[what]());
