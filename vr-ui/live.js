// Live updates: the /api/events stream, Claude jobs and the header job bar.

import { $, h, put } from './dom.js';
import { get } from './api.js';
import { S, emit } from './state.js';
import { jobDone, jobActive, jobRank, jobHere, toolChip } from './model.js';
import { baseName } from './fmt.js';
import { loadThreads, loadDiff, loadLog, refreshWorktrees } from './data.js';
import { renderCompare } from './controls.js';
import { renderPanel, openThread } from './panel.js';
import { stopJob } from './actions.js';

// The header job bar: the running job (the runner is one queue for every
// worktree, so it may be another worktree's, holding this one up), else
// the oldest queued; '+N queued' counts the jobs waiting behind it. Built
// once per shown job, then only its state, seconds and count change, so
// its Stop button keeps its clicks. No cost: it arrives only with the
// job's end, when the bar moves on (the card shows it).
let barEls = null; // {key, state, secs, queued, stop}

function renderJobBar() {
  const bar = $('#jobbar');
  const active = [...S.jobs.values()].filter(jobActive);
  if (!active.length) {
    bar.hidden = true;
    return;
  }
  const j = active.find((x) => x.state === 'running') || active[0];
  const here = jobHere(S, j);
  const tid = j.thread_id;
  // A worktree switch relabels it, and so does learning its mode or
  // thread: a stream delta can create the job before /api/jobs or the
  // full job event says what it is.
  const key = `${j.id}:${here}:${tid || ''}:${j.mode || ''}`;
  if (!barEls || barEls.key !== key || !bar.contains(barEls.stop)) {
    const w = here ? null : S.worktrees.find((x) => x.path === j.wt);
    barEls = {
      key,
      state: h('b'),
      secs: h('span', { class: 'muted' }),
      queued: h('span', { class: 'muted' }),
    };
    // The text gives way (an ellipsis) before the spinner or Stop do.
    put(bar,
      h('span', { class: 'spinner' }),
      h('span', { class: 'jb-text' },
        'Claude: ',
        barEls.state,
        here
          ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); if (tid) openThread(tid); } }, tid || String(j.id))
          : h('span', { title: j.wt }, `${w ? w.name : baseName(j.wt || '')} ${tid || j.id}`),
        ` ${j.mode || ''}`,
        barEls.secs, barEls.queued),
      barEls.stop = h('button', { class: 'btn sm danger', onclick: () => stopJob(j.id) }, 'Stop'));
  }
  const state = j.state || 'running';
  // Running: since it started; queued: since it was asked.
  const since = state === 'queued' ? j.created : j.started || j.created;
  const secs = since ? Math.max(0, Math.round((Date.now() - new Date(since)) / 1000)) : null;
  const waiting = active.filter((x) => x !== j && x.state === 'queued').length;
  const set = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };
  set(barEls.state, `${j.stopping ? 'stopping…' : state} `);
  barEls.stop.disabled = !!j.stopping;
  set(barEls.secs, secs != null ? ` ${secs}s` : '');
  set(barEls.queued, waiting ? ` (+${waiting} queued)` : '');
  bar.hidden = false;
}

// The job bar's elapsed seconds tick while it shows.
export function startJobTicker() {
  setInterval(() => {
    if (!$('#jobbar').hidden) renderJobBar();
  }, 1000);
}

// Runner events: {type:"job", job_id, thread_id, state, job?: {...full job},
// text_delta?: str, tool?: {name, summary, id, denied}}. Deltas omit `job`
// (and come for this worktree's jobs only); a denied call republishes the
// job, whose tools then replace the chips.
// seed: the job comes from /api/jobs (page load, worktree switch, SSE
// resync): store it and draw it, but don't treat it as just finished.
// A snapshot older than what is held (a POST's answer arriving after the
// stream moved the job on: queued, then running, then done) is dropped:
// a job never goes back a state.
export function onJob(ev, { seed = false } = {}) {
  const inc = ev.job || {};
  const id = inc.id ?? ev.job_id;
  if (id == null) return;
  const seen = S.jobs.has(id);
  const cur = S.jobs.get(id) || { _stream: '', _tools: [] };
  const state = inc.state || ev.state;
  if (seen && state && jobRank({ state }) < jobRank(cur)) return;
  const was = seen ? cur.state : null;
  Object.assign(cur, inc, { id });
  if (state) cur.state = state;
  if (ev.thread_id && !cur.thread_id) cur.thread_id = ev.thread_id;
  if (ev.wt && !cur.wt) cur.wt = ev.wt;
  S.jobs.set(id, cur);
  renderJobBar();
  if (!jobHere(S, cur)) return; // another worktree's: the bar is all it touches
  if (typeof ev.text_delta === 'string') cur._stream += ev.text_delta;
  else if (typeof inc.text === 'string' && inc.text.length > cur._stream.length) cur._stream = inc.text;
  if (ev.tool) cur._tools.push(toolChip(ev.tool));
  else if (Array.isArray(inc.tools)) cur._tools = inc.tools.map(toolChip);
  if (cur._stream.length > 20000) cur._stream = '…' + cur._stream.slice(-20000);
  const tid = cur.thread_id;
  const c = tid && S.cards.get(tid);
  if (c) c.renderLive();
  if (seen && was === cur.state) return;
  // A new job, or one that starts or ends: the status line's thread part,
  // the row's 'Claude queued' / 'Claude running' badge and the card's
  // buttons; the thread's `can` (what waits for the run) comes with a
  // fresh list.
  emit('job-state', cur);
  if (c && c.th) c.updateBtns();
  if (seed) return;
  threadsSoon();
  if (seen && jobDone(cur) && cur.mode === 'fix') loadDiff({ keepScroll: true });
  renderPanel();
}

// The server's since-Claude tree changed (a Fix took a new snapshot, or
// a restart dropped it): the compare switch, and the Fix cards whose
// 'Show since Claude' depends on owning it.
function setSince(tree) {
  if (tree === S.since) return;
  S.since = tree;
  renderCompare();
  for (const c of S.cards.values()) if (c.lv) c.renderLive();
}

// EventSource retries by itself after a dropped connection, but gives up
// for good (readyState CLOSED) on an HTTP error or a wrong content type:
// then reconnect here, backing off up to 30s. The server's watch starts
// afresh per connection, so whatever changed while the stream was down
// is refetched when it opens again.
let es = null;
let lost = false, retryT = null, retryMs = 1000;
let tThreads = null, tGit = null;

// One threads load for a burst of changes.
function threadsSoon() {
  clearTimeout(tThreads);
  tThreads = setTimeout(loadThreads, 250);
}

// Reopen the stream after retryMs, backing off up to 30s.
function scheduleRetry() {
  clearTimeout(retryT);
  retryT = setTimeout(open, retryMs);
  retryMs = Math.min(retryMs * 2, 30000);
}

export function connectEvents() {
  lost = false; // a new worktree's stream: the caller loads its data
  retryMs = 1000;
  open();
}

// Refresh: a stream that gave up starts again.
export function ensureEvents() {
  if (!es || es.readyState === EventSource.CLOSED) connectEvents();
}

// No stream (the worktree is gone from disk); ensureEvents restarts one.
export function closeEvents() {
  clearTimeout(retryT);
  clearTimeout(dogT);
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
  const src = (es = new EventSource('/api/events?wt=' + encodeURIComponent(S.wt)));
  feed(src);
  src.onopen = () => {
    if (src !== es) return;
    feed(src);
    setLive(true);
    retryMs = 1000;
    if (lost) resync();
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
  loadJobs();
  loadLog();
  refreshWorktrees();
  if (S.mode !== 'commits') loadDiff({ keepScroll: true });
  else loadThreads();
}

function onEvent(m) {
  let ev;
  try {
    ev = JSON.parse(m.data);
  } catch {
    return;
  }
  const isJob = ev.type && String(ev.type).startsWith('job');
  // Job events come for every worktree (onJob sorts them out).
  if (!isJob && ev.wt && S.wt && ev.wt !== S.wt) return;
  if (ev.type === 'hello') {
    // The server's since-Claude tree: null after a restart (it was in memory).
    setSince(ev.since || null);
  } else if (ev.type === 'changed' && ev.what === 'threads') {
    threadsSoon();
  } else if (ev.type === 'changed' && ev.what === 'git') {
    // A checkout renames the branch in the picker; an amend can take a
    // picked commit off the log (loadLog says so).
    clearTimeout(tGit);
    tGit = setTimeout(() => {
      refreshWorktrees();
      loadLog();
      if (S.mode !== 'commits') loadDiff({ keepScroll: true });
    }, 600);
  } else if (ev.type === 'since') {
    setSince(ev.tree);
  } else if (isJob) {
    onJob(ev);
  }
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

// The server's jobs (every worktree's). An active job held here that the
// list no longer has died with a server restart: it ends as stopped, with
// why, so its Stop and the Ask menu stop waiting on it. Only jobs held
// before the request count (one queued since may not be listed yet).
export async function loadJobs() {
  const held = [...S.jobs.values()].filter(jobActive).map((j) => j.id);
  try {
    const d = await get('/api/jobs', { wt: S.wt });
    const listed = new Set((d.jobs || []).map((j) => j.id));
    for (const j of d.jobs || []) onJob({ type: 'job', job: j }, { seed: true });
    for (const id of held) {
      const j = S.jobs.get(id);
      if (j && jobActive(j) && !listed.has(id)) {
        onJob({ type: 'job', job: { id, state: 'stopped', stopping: false, error: 'The vr server restarted; this run was lost.' } });
      }
    }
  } catch {
    /* runner may be missing */
  }
  if (S.threads.length) renderPanel();
}
