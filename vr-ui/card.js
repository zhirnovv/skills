// Thread cards: built once per thread id and updated in place, so the reply
// box keeps its text and focus, and an open menu stays open, across live
// updates. A card is the body of an open thread in the threads panel: it
// sits under the thread's row, which is its header (id, location, status),
// so the card itself has no head and no collapse control.

import { h, put, bindTextarea, retryBtn } from './dom.js';
import { rangeText, shortSha, fmtTime, baseName, COMPOSE_HINT } from './fmt.js';
import { jobDone, jobActive, jobCost, COST_NOTE, jobTurns, pinOf, isUnpinned, whyNot, repinLines, KIND_LABEL, PIN_TEXT } from './model.js';
import { badge, authorLabel, anchorBadge, pinBadge, elsewhereBadge } from './chips.js';
import { menu, setMenuDisabled } from './menu.js';
import { renderMarkdown } from './md.js';
import { on } from './state.js';

// The reply box sizes itself in CSS where the browser can (autosize).
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

// Tiny LCS line diff for the as-written/now view.
function lineDiff(a, b) {
  const n = a.length, m = b.length;
  if (n * m > 40000) return [...a.map((t) => ['-', t]), ...b.map((t) => ['+', t])];
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i].trimEnd() === b[j].trimEnd() ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i].trimEnd() === b[j].trimEnd()) { out.push([' ', b[j]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push(['-', a[i++]]);
    else out.push(['+', b[j++]]);
  }
  while (i < n) out.push(['-', a[i++]]);
  while (j < m) out.push(['+', b[j++]]);
  return out;
}

function codeBlock(rows) {
  // rows: [{n, mark, text, cls}]
  const pre = h('div', { class: 'mini' });
  for (const r of rows) {
    pre.appendChild(
      h('div', { class: 'ml ' + (r.cls || '') },
        h('span', { class: 'mn' }, r.n == null ? '' : String(r.n)),
        h('span', { class: 'mm' }, r.mark || ' '),
        h('span', { class: 'mt' }, r.text === '' ? ' ' : r.text)),
    );
  }
  return pre;
}

function asWrittenRows(th) {
  const before = th.before || [], snip = th.snippet || [], after = th.after || [];
  const start = (th.lines ? th.lines[0] : 1) - before.length;
  const rows = [];
  let n = start;
  for (const t of before) rows.push({ n: n++, text: t, cls: 'ctx' });
  for (const t of snip) rows.push({ n: n++, text: t, cls: 'hit', mark: '▌' });
  for (const t of after) rows.push({ n: n++, text: t, cls: 'ctx' });
  return rows;
}

// The 'now' label's lead: the anchor's path when the thread's code moved
// to another file.
const otherPath = (th, a) => (a.path === th.path ? '' : a.path + ' · ');

// Files at a tree for the 'now' excerpts ('target|path' -> lines), shared
// by the cards; a new diff drops them.
const fileCache = new Map();
on('files', () => fileCache.clear());

// The 'now' excerpt: the anchor's lines in file (all lines at the
// anchor's target), diffed against the snippet, inside the same context as
// 'as written' (as many lines before and after as th.before / th.after),
// so toggling the two keeps the window. label(text) builds the label row.
function nowParts(th, a, file, label) {
  const [s, e] = a.lines;
  const nb = (th.before || []).length, na = (th.after || []).length;
  const from = Math.max(1, s - nb);
  const rows = [];
  for (let n = from; n < s; n++) rows.push({ n, text: file[n - 1], cls: 'ctx' });
  const d = lineDiff(th.snippet || [], file.slice(s - 1, e));
  let n = s;
  for (const [m, t] of d) {
    // unchanged commented lines look as they do 'as written' (tinted, ▌)
    rows.push({ n: m === '-' ? null : n++, mark: m === ' ' ? '▌' : m, text: t, cls: m === '-' ? 'del' : m === '+' ? 'add' : 'hit' });
  }
  for (let k = e + 1; k <= Math.min(file.length, e + na); k++) {
    // a file's final newline leaves an empty last element: not a line
    if (k === file.length && file[k - 1] === '') break;
    rows.push({ n: k, text: file[k - 1], cls: 'ctx' });
  }
  const same = d.every((r) => r[0] === ' ');
  // Old-side lines are read at the merge base, where they never change:
  // say what they are rather than 'unchanged'.
  const what = th.side === 'old' ? `deleted on the branch · as at base ${shortSha(a.target)}`
    : same ? 'unchanged since written' : 'diff vs as written';
  return [label(`${otherPath(th, a)}L${rangeText(a.lines)} · ${what}`),
    codeBlock(rows)];
}

// The 'now' excerpt when the commented lines are gone but the file is not
// (an outdated thread whose lines were removed): the nearest current code,
// the same window 'as written' shows, around where the lines were. vr show
// --now gives Claude the same (cli.now_view).
function nearParts(th, a, file, label) {
  const n = file.length && file[file.length - 1] === '' ? file.length - 1 : file.length;
  const want = (th.before || []).length + (th.snippet || []).length + (th.after || []).length;
  let from = Math.max(1, th.lines[0] - (th.before || []).length);
  if (from > n) from = Math.max(1, n - want + 1);
  const to = Math.min(n, from + Math.max(want, 1) - 1);
  const rows = [];
  for (let k = from; k <= to; k++) rows.push({ n: k, text: file[k - 1], cls: 'ctx' });
  return [label(`${otherPath(th, a)}lines removed · nearest current code`),
    rows.length ? codeBlock(rows) : null];
}

// The Ask menu's items: [label, tooltip when it applies].
const ASK_ITEM = { answer: ['Answer', 'Reply to the thread; read-only tools'], fix: ['Fix', 'Edit the worktree (never commits)'] };
const SEND_TIP = 'Mark for /v:review in the terminal (S)';

// Rebuilds lv[name] (an element of the live area) from build() only when
// key, what it shows, changed.
function putIfChanged(lv, name, key, build) {
  if (lv.keys[name] === key) return;
  lv.keys[name] = key;
  put(lv[name], ...build());
}

// Event chips on a comment; 'resolve' is labelled from the resolution.
const EV = { sent: 'Sent to Claude', reopen: 'Reopened', 'ask-answer': 'Asked Claude', 'ask-fix': 'Asked Claude to fix', repin: 'Repinned', late: 'Before your reply' };

// ---------------------------------------------------------------------------

// ctx (actions.cardCtx): mode, jobFor, stopJob, act, ask, fetchFile,
// resolve(tid, kind, {draft}), reopen(tid), op(tid, op, body, okMsg),
// reveal(el) (scroll el into the panel's view), showSince() (the
// 'since Claude' compare) and since() (the tree it compares from: the
// latest Fix's snapshot, which that job's `since` names), pick(th) / whyNotPick(th) (lines selected in
// the diff to repin to, model.repinPick) and repinTo(tid, pick).
//
// A card does one thing at a time: while a reply, resolve, send, repin or
// ask is in flight (this.busy) its buttons are disabled and a second
// request (a double click, a repeated key) is ignored.
export class Card {
  constructor(tid, ctx) {
    this.tid = tid;
    this.ctx = ctx;
    this.view = 'written';
    this.place = null; // 'diff' | 'ghost' | 'panel' | 'unplaced' (files.placeThreads)
    this.err = null; // {msg, status, canForce, mode, job}
    this.posting = null; // {body, n}: a reply on its way (sendReply)
    this.busy = false;
    this.codeSeq = 0; // renderCode calls: a load answers only the latest
    this.lv = null; // live-job DOM, built once per job id (renderLive)
    this.el = h('div', { class: 'card', dataset: { tid } });
    this.code = h('div', { class: 'c-code' });
    this.warn = h('div', { class: 'c-pin', hidden: true });
    this.conv = h('div', { class: 'c-conv' });
    this.live = h('div', { class: 'c-live', hidden: true });
    this.errEl = h('div', { class: 'c-err', hidden: true });
    this.box = h('textarea', {
      class: 'c-reply',
      rows: '1',
      placeholder: `Reply · ${COMPOSE_HINT}`,
      oninput: () => this.autosize(),
    });
    // Esc leaves insert mode; the page's keys take over again.
    bindTextarea(this.box, { submit: () => this.sendReply(), escape: () => this.box.blur() });
    this.btns = this.buildBtns();
    this.foot = h('div', { class: 'c-foot' }, this.box, this.btns);
    this.body = h('div', { class: 'c-body' }, this.code, this.warn, this.conv, this.live, this.errEl, this.foot);
    this.el.append(this.body);
    // Typing in the reply box never reaches the key commands: the key
    // layer ignores keys from text boxes (dom.editable).
  }

  // The box grows with its text up to 300px: CSS field-sizing where the
  // browser has it (it also fits a placeholder wrapped in a narrow pane),
  // else measured here.
  autosize() {
    if (FIELD_SIZING) return;
    this.box.style.height = 'auto';
    this.box.style.height = Math.min(this.box.scrollHeight, 300) + 'px';
  }

  // Whether the live-job area shows: always for an open thread; for a
  // resolved one while its job is on, or when that job ended no earlier
  // than the resolution (the run resolved it, or ran on after a resolve),
  // so the run stays where Ask Claude was clicked. It depends on state
  // only, so an open page and a reload agree; a resolve after the run
  // hides it.
  get isExpanded() {
    if (!this.th || this.th.status !== 'resolved') return true;
    const job = this.ctx.jobFor(this.tid);
    if (!job) return false;
    if (jobActive(job)) return true;
    const end = Date.parse(job.ended || job.created || '');
    const res = Date.parse((this.th.resolution || {}).at || '');
    return !!end && !(res > end);
  }

  focusReply() {
    this.box.focus({ preventScroll: true });
  }

  toggleView() {
    this.setView(this.view === 'written' ? 'now' : 'written');
  }

  // Runs fn as the card's one request in flight; null (and fn never runs)
  // while another is.
  async run(fn) {
    if (this.busy) return null;
    this.setBusy(true);
    try {
      return await fn();
    } finally {
      this.setBusy(false);
    }
  }

  // The reply box goes read-only (keeping its focus and text); the
  // buttons and menus disable (updateBtns).
  setBusy(on) {
    this.busy = on;
    this.el.setAttribute('aria-busy', String(on));
    this.box.readOnly = on;
    if (this.th) this.updateBtns();
  }

  // The reply goes out with the box dimmed and the button reading
  // 'Posting…'; the box empties as soon as the comment shows in the
  // conversation (the live update may come before the POST's answer).
  async sendReply() {
    const body = this.box.value.trim();
    if (!body || this.busy) return null;
    this.posting = { body, n: (this.th.comments || []).length };
    this.el.classList.add('posting');
    this.replyBtn.textContent = 'Posting…';
    try {
      const ok = await this.act('reply', { body });
      if (ok) this.clearPosted();
      return ok;
    } finally {
      this.posting = null;
      this.el.classList.remove('posting');
      this.replyBtn.textContent = 'Reply';
    }
  }

  // The posted reply left the box (unless it was edited meanwhile).
  clearPosted() {
    if (this.posting && this.box.value.trim() === this.posting.body) {
      this.box.value = '';
      this.autosize();
    }
  }

  setErr(msg, extra) {
    this.err = msg ? { msg, ...(extra || {}) } : null;
    this.renderErr();
  }

  // What an ApiError adds to the card's error: its status, and the job a
  // refusal waits on (server _job_check), so the error goes when it ends.
  errExtra(e) {
    return { status: e.status, job: (e.data && e.data.job) || null };
  }

  // After the server is reachable again: an error that only said it was
  // not (ApiError status 0) no longer holds.
  clearConnectionError() {
    if (this.err && this.err.status === 0) this.setErr(null);
  }

  // A new list hands every card its thread: one that is unchanged keeps
  // its excerpt, pin row and comments as they are (a text selection, the
  // focused button and an open menu survive); only the parts that update in
  // place (the run, the buttons) are touched.
  update(th) {
    const sig = JSON.stringify(th);
    const changed = sig !== this.sig;
    // An error about the old state (a resolve that lost a race) goes once
    // the card shows the new one.
    if (this.th && this.err && th.status !== this.th.status) this.setErr(null);
    this.th = th;
    this.sig = sig;
    if (this.posting && (th.comments || []).slice(this.posting.n).some((c) => c.author !== 'claude' && (c.body || '').trim() === this.posting.body)) this.clearPosted();
    if (changed) {
      this.el.classList.toggle('resolved', th.status === 'resolved');
      this.renderCode();
      this.renderWarn();
      this.renderConv();
    }
    this.renderLive();
    this.updateBtns();
  }

  setView(v) {
    this.view = v;
    this.renderCode();
  }

  // The excerpt's label row: 'Code', the As written | Now toggle, the anchor
  // state and what is shown.
  codeLabel(text, cls, extra) {
    const th = this.th;
    const seg = h('span', { class: 'seg' },
      h('button', { class: this.view === 'written' ? 'on' : '', 'aria-pressed': String(this.view === 'written'), title: 'The code as it was when the comment was written (w)', onclick: () => this.setView('written') }, 'As written'),
      h('button', { class: this.view === 'now' ? 'on' : '', 'aria-pressed': String(this.view === 'now'), title: 'The code as it is now, diffed against as written (w)', onclick: () => this.setView('now') }, 'Now'));
    return h('div', { class: 'mini-label' + (cls ? ' ' + cls : '') },
      h('span', null, 'Code'), seg, this.anchorChip(), h('span', { class: 'mini-what', title: text }, text), extra || null);
  }

  // Where the code is now. When the thread is not pinned the pin word
  // (vr/pin.py: outdated / orphan / lost) is the one that holds, resolved
  // or not; an open thread's pin row (renderWarn) already says it, so the
  // excerpt then adds no second word for the same state.
  // A resolved orphan reads as its anchor: the code is still there, and
  // which commit holds it no longer matters (nothing repins it).
  anchorChip() {
    const th = this.th;
    const p = pinOf(th);
    if (p !== 'pinned' && !(p === 'orphan' && th.status !== 'open')) return isUnpinned(th) ? null : pinBadge(th);
    return anchorBadge(th);
  }

  // A load in flight answers only the latest call (codeSeq): a newer one
  // (a view switch, a changed thread) has drawn the card since; a list
  // that left the thread unchanged doesn't count.
  async renderCode() {
    const th = this.th;
    const seq = ++this.codeSeq;
    if (th.broken) {
      put(this.code);
      return;
    }
    // A thread on a binary file (vr no longer takes new ones) has no lines:
    // its stored snippet is raw bytes.
    if (th.anchor && th.anchor.binary) {
      put(this.code, h('div', { class: 'mini-label' }, h('span', null, 'Code'), this.anchorChip(), h('span', { class: 'mini-what' }, 'binary file, no code excerpt')));
      return;
    }
    if (this.view === 'written') {
      // The snippet was read from th.src: HEAD's commit, the worktree
      // snapshot when dirty, the merge-base for the old side.
      const from = th.side === 'old' ? `base ${shortSha(th.src)}` : `${shortSha(th.commit)}${th.dirty ? ' (uncommitted)' : ''}`;
      put(this.code, this.codeLabel(`@ ${from} · L${rangeText(th.lines)}${th.side === 'old' ? ' (old)' : ''}`),
        codeBlock(asWrittenRows(th)));
      return;
    }
    const a = th.anchor || {};
    if (!a.target || !a.path) {
      put(this.code, this.codeLabel('the commented code was not found in this view'));
      return;
    }
    const key = `${a.target}|${a.path}`;
    let file = fileCache.get(key);
    if (!file) {
      put(this.code, this.codeLabel('loading…'));
      try {
        file = await this.ctx.fetchFile(a.target, a.path);
        fileCache.set(key, file);
      } catch (e) {
        if (seq !== this.codeSeq) return;
        const retry = retryBtn(() => this.renderCode(), 'btn sm ghost');
        put(this.code, e.status === 404 ? this.codeLabel(`${a.path} is not in this view (deleted)`)
          : this.codeLabel(`Could not load the current code: ${e.message}`, 'err', retry));
        return;
      }
      if (seq !== this.codeSeq) return;
    }
    const label = (text) => this.codeLabel(text);
    put(this.code, ...(a.lines ? nowParts(th, a, file, label) : nearParts(th, a, file, label)));
  }

  // Not pinned (vr/pin.py): say why, then the ways out, in one layout for
  // every pin state: the reason on its own line, the buttons together
  // below it. The row above (the card's head) already shows the pin badge;
  // 'not in this diff' joins the reason here, because the row then shows
  // the pin state instead. Outdated threads can be resolved as fixed or
  // verified by Claude; triage asks Claude to repin or discard.
  renderWarn() {
    const th = this.th;
    const p = pinOf(th);
    if (th.broken || th.status !== 'open' || p === 'pinned') {
      put(this.warn);
      this.warn.hidden = true;
      this.pinBtns = [];
      this.pickBtn = null;
      return;
    }
    this.warn.hidden = false;
    const tid = this.tid;
    const lines = repinLines(th);
    // [button, action (a th.can key), tooltip when it applies]: updateBtns
    // disables each with the server's reason as its tooltip.
    const btn = (cls, label, act, tip, onclick) => [h('button', { class: 'btn sm' + cls, onclick }, label), act, tip];
    this.pinBtns = [
      p === 'outdated' ? btn('', 'Resolve as fixed', 'resolve', 'Resolve as fixed (sf)', () => this.ctx.resolve(tid, 'code-change')) : null,
      lines ? btn(th.pin.repinTo ? ' primary' : '', `Repin to L${rangeText(lines)}`, 'repin', `Pin it to ${th.pin.path}:${rangeText(lines)} as the code is now (p)`,
        () => this.ctx.op(tid, 'repin', { lines, path: th.pin.path }, `${tid} repinned`)) : null,
      p === 'outdated'
        ? btn(' claude', 'Ask Claude to verify', 'verify', 'Claude checks whether the new code addresses the comment (av)', () => this.ask('verify'))
        : btn(' claude', 'Ask Claude', 'triage', 'Claude repins it, discards it, or leaves it to you (at)', () => this.ask('triage')),
      btn('', 'Clear', 'discard', 'Resolve as discarded: it no longer applies (dd)', () => this.ctx.resolve(tid, 'discarded')),
    ].filter(Boolean);
    // Lines you pick: select them in the diff (the comment draft's range),
    // then this pins the thread there (updatePick keeps it current).
    this.pickBtn = h('button', { class: 'btn sm', onclick: () => this.repinToPick() }, 'Repin to selection');
    const els = this.pinBtns.map((b) => b[0]);
    els.splice(this.pinBtns.findIndex((b) => b[1] === 'verify' || b[1] === 'triage'), 0, this.pickBtn);
    const c = p === 'outdated' && th.suggestCommit;
    put(this.warn,
      h('div', { class: 'c-pin-why' },
        this.place === 'panel' ? elsewhereBadge(th) : null,
        h('span', { class: 'why' }, th.pin.why || PIN_TEXT[p][1], c ? ` (${c === 'worktree' ? 'uncommitted change' : 'by ' + c})` : '')),
      h('div', { class: 'c-pin-acts' }, ...els));
    this.updateBtns();
  }

  // Repin to selection: enabled while the diff holds lines that fit
  // (model.repinPick) and the thread may be repinned, and labelled with them.
  updatePick() {
    const b = this.pickBtn;
    if (!b) return;
    const why = whyNot(this.th, 'repin');
    const pick = !why && this.ctx.pick(this.th);
    b.textContent = pick ? `Repin to ${pick.path === this.th.path ? '' : baseName(pick.path) + ':'}L${rangeText(pick.lines)}` : 'Repin to selection';
    b.title = pick ? `Pin it to the lines selected in the diff: ${pick.path}:${rangeText(pick.lines)}`
      : why || `${this.ctx.whyNotPick(this.th)} (Drag across line numbers, or V then p.)`;
    b.classList.toggle('primary', !!pick);
    b.setAttribute('aria-disabled', String(!pick));
  }

  repinToPick() {
    const pick = !whyNot(this.th, 'repin') && this.ctx.pick(this.th);
    if (!pick) return this.setErr(this.pickBtn.title);
    return this.ctx.repinTo(this.tid, pick);
  }

  renderConv() {
    const th = this.th;
    if (th.broken) {
      put(this.conv, h('div', { class: 'err' }, `Cannot parse ${th.file}: ${th.error || ''}`));
      return;
    }
    // The resolution that stands names its kind (KIND_LABEL, as the row
    // badge and toasts do); earlier resolves, undone by a reopen, don't
    // record theirs.
    const res = th.status === 'resolved' ? th.resolution || {} : {};
    const evLabel = (e, c) => (e === 'resolve' ? (res.comment === c.id && KIND_LABEL[res.kind]) || KIND_LABEL.manual : EV[e] || e);
    // A repin with nothing to say (the same code on a rewritten commit,
    // pin.repin) is bookkeeping: not shown.
    const shown = (th.comments || []).filter((c) => (c.body || '').trim() || !(c.events || []).every((e) => e === 'repin'));
    put(this.conv,
      ...shown.map((c) => {
        const ev = (c.events || []).map((e) => badge(evLabel(e, c)));
        const body = (c.body || '').trim();
        return h('div', { class: 'cm' + (c.author === 'claude' ? ' cm-claude' : '') + (body ? '' : ' cm-ev') },
          h('div', { class: 'cm-h' },
            authorLabel(c.author),
            h('span', { class: 'muted small', title: c.at }, fmtTime(c.at)),
            ev,
            c.run ? badge(c.run, 'neutral', { mono: true }) : null),
          body ? h('div', { class: 'md' }, renderMarkdown(body)) : null);
      }),
    );
  }

  // The live job area: built once per job id, then updated in place, so the
  // Stop button keeps receiving clicks and the stream keeps its scroll and
  // selection while deltas arrive every ~150 ms.
  renderLive() {
    const job = this.th ? this.ctx.jobFor(this.tid) : null;
    // A refusal that held while a run was on ('reply when the run ends')
    // no longer does once it ends.
    if (this.err && this.err.job && !(job && job.id === this.err.job && jobActive(job))) this.setErr(null);
    if (!job || !this.isExpanded) {
      if (this.lv) put(this.live);
      this.lv = null;
      this.live.hidden = true;
      return;
    }
    this.live.hidden = false;
    if (!this.lv || this.lv.id !== job.id) this.buildLive(job);
    const lv = this.lv;
    const done = jobDone(job);
    const stopped = job.state === 'stopped';
    const failed = job.state === 'failed';
    // A stop with no error is the user's; the runner's (timeout, shutdown)
    // says why in job.error.
    const st = stopped ? (job.error ? 'stopped' : 'stopped by you')
      : !done && job.stopping ? 'stopping…' : job.state || 'queued';
    lv.badge.textContent = `${job.mode || 'answer'} · ${st}`;
    lv.badge.className = 'badge tone-' + (!done ? 'claude' : stopped ? 'warning' : failed ? 'danger' : 'success');
    const meta = [jobCost(job), jobTurns(job)].filter(Boolean).join(' · ');
    lv.meta.textContent = meta;
    lv.meta.title = jobCost(job) ? COST_NOTE : '';
    lv.meta.hidden = !meta;
    lv.spin.hidden = done;
    lv.stop.hidden = done;
    lv.stop.disabled = !!job.stopping;
    // Tools ({label, denied}, model.toolChip): append the new ones; rebuild
    // when the list was replaced or a chip turned denied. A denied call's
    // chip is red, and the list under the stream names each denial.
    const tools = job._tools || [];
    const sig = tools.map((t) => (t.denied ? '!' : ' ') + t.label).join('\n');
    const grew = !lv.toolSig || sig === lv.toolSig || sig.startsWith(lv.toolSig + '\n');
    if (!grew) put(lv.tools);
    for (const t of tools.slice(grew ? lv.ntools : -12)) {
      lv.tools.appendChild(badge(t.label, t.denied ? 'danger' : 'neutral',
        { mono: true, cut: true, title: t.denied ? `Denied by the permission rules: ${t.label}` : t.label }));
    }
    while (lv.tools.children.length > 12) lv.tools.firstChild.remove();
    lv.ntools = tools.length;
    lv.toolSig = sig;
    lv.tools.hidden = !tools.length;
    // Stream: append the delta when the text grew, else replace it; follow
    // the end only when the reader is already there. A finished run's reply
    // is in the thread; a stopped or failed one keeps what it wrote, muted.
    const partial = done && (stopped || failed);
    const text = done && !partial ? '' : job._stream || job.text || '';
    const s = lv.stream;
    s.classList.toggle('muted', partial);
    s.title = partial ? 'What Claude wrote before the run ended (not posted)' : '';
    if (text !== lv.text) {
      const atEnd = s.scrollTop + s.clientHeight >= s.scrollHeight - 4;
      const top = s.scrollTop;
      if (lv.text && text.startsWith(lv.text)) s.appendChild(document.createTextNode(text.slice(lv.text.length)));
      else s.textContent = text;
      lv.text = text;
      s.scrollTop = atEnd ? s.scrollHeight : top;
    }
    s.hidden = !text;
    lv.unverified.hidden = !(done && !stopped && !failed && job.mode === 'fix' && (!job.action || job.action === 'edit'));
    // A finished Fix names the files it changed (a stopped or failed one's
    // error already does) and links to the compare since its snapshot. The
    // server keeps only the latest Fix's snapshot (S.since): an earlier
    // Fix's card lists its files without the link, which would show
    // another run's edits.
    const edited = done && !partial && job.mode === 'fix' ? (job.edited || []).map(String) : [];
    const own = !!job.since && job.since === this.ctx.since();
    putIfChanged(lv, 'edited', edited.join('\n') + own, () => [edited.length ? h('span', null, `Edited ${edited.length === 1 ? '' : edited.length + ' files: '}`) : null,
      ...edited.map((p, i) => [i ? ', ' : '', h('code', null, p)]),
      edited.length && own ? h('button', { class: 'btn sm ghost', title: 'Compare the worktree with the snapshot taken before this Fix', onclick: () => this.ctx.showSince() }, 'Show since Claude') : null]);
    lv.edited.hidden = !edited.length;
    // runner.py words each denial ('Bash: rm -rf /tmp/x'); list them all.
    const denials = (job.denials || []).map(String);
    putIfChanged(lv, 'denials', denials.join('\n'), () => [denials.length ? h('div', null, `Permission denied (${denials.length}):`) : null,
      ...denials.map((d) => h('div', null, h('code', null, d)))]);
    lv.denials.hidden = !denials.length;
    // An error shows whatever the state (a timeout is 'stopped' with an error).
    const err = job.error;
    lv.errTail.textContent = err ? String(err).slice(-1200) : '';
    lv.errTail.hidden = !err;
  }

  buildLive(job) {
    const lv = {
      id: job.id,
      badge: badge(''),
      meta: h('span', { class: 'badge tone-neutral badge--mono', hidden: true }),
      spin: h('span', { class: 'spinner' }),
      stop: h('button', { class: 'btn sm danger', onclick: () => this.ctx.stopJob(job.id) }, 'Stop'),
      tools: h('div', { class: 'tools', hidden: true }),
      stream: h('div', { class: 'stream', hidden: true }),
      unverified: h('div', { class: 'unverified', hidden: true }, 'unverified: run ed:check'),
      edited: h('div', { class: 'edited muted small', hidden: true }),
      denials: h('div', { class: 'muted small', hidden: true }),
      errTail: h('pre', { class: 'err-tail', hidden: true }),
      ntools: 0,
      toolSig: '',
      text: '',
      keys: {},
    };
    put(this.live,
      h('div', { class: 'live-h' }, authorLabel('claude'), lv.badge, lv.meta, lv.spin, h('span', { class: 'grow' }), lv.stop),
      lv.tools, lv.stream, lv.unverified, lv.edited, lv.denials, lv.errTail);
    this.lv = lv;
  }

  renderErr() {
    const e = this.err;
    if (!e) {
      put(this.errEl);
      this.errEl.hidden = true;
      return;
    }
    this.errEl.hidden = false;
    put(this.errEl,
      h('span', null, e.msg),
      e.canForce ? h('button', { class: 'btn sm danger', title: 'Run Fix on top of the edits Claude did not make', disabled: this.busy, onclick: () => this.ask(e.mode, true) }, 'Fix anyway') : null,
      h('button', { class: 'btn sm ghost', title: 'Dismiss', disabled: this.busy, onclick: () => this.setErr(null) }, '×'),
    );
  }

  // The button row, built once; updateBtns only toggles what applies.
  buildBtns() {
    const tid = this.tid;
    this.askMenu = menu('Ask Claude', ['answer', 'fix'].map((m) => [ASK_ITEM[m][0], () => this.ask(m), ASK_ITEM[m][1], m]), { cls: 'claude' });
    this.resolveMenu = menu('Resolve', [
      // From this menu only, the reply box text goes along as the closing
      // comment (the user sees it next to the menu).
      [KIND_LABEL['code-change'], () => this.ctx.resolve(tid, 'code-change', { draft: true }), 'The code now does what was asked'],
      [KIND_LABEL.answered, () => this.ctx.resolve(tid, 'answered', { draft: true })],
      [KIND_LABEL.wontfix, () => this.ctx.resolve(tid, 'wontfix', { draft: true })],
      ['No reason', () => this.ctx.resolve(tid, 'manual', { draft: true }), 'Resolve without a reason (shows as Resolved)'],
    ]);
    this.sendBtn = h('button', {
      class: 'btn sm claude',
      onclick: () => this.ctx.op(tid, 'sent', {}, `Sent ${tid} to Claude`),
    }, 'Send to Claude');
    this.reopenBtn = h('button', { class: 'btn sm', onclick: () => this.ctx.reopen(tid) }, 'Reopen');
    this.replyBtn = h('button', { class: 'btn primary sm', onclick: () => this.sendReply() }, 'Reply');
    return h('div', { class: 'c-btns' },
      this.replyBtn,
      this.askMenu, this.resolveMenu, this.sendBtn, this.reopenBtn);
  }

  // The only writer of the buttons' disabled state: off while a request
  // is in flight (busy), else each by its action's th.can (model.whyNot),
  // the reason as its tooltip. The Ask menu waits for a run on the thread
  // as a whole; its items say why each doesn't apply.
  updateBtns() {
    const th = this.th;
    this.foot.hidden = !!th.broken;
    for (const b of this.errEl.querySelectorAll('button')) b.disabled = this.busy;
    if (th.broken) return;
    const set = (el, act, tip) => {
      const why = whyNot(th, act);
      el.disabled = this.busy || !!why;
      el.title = why || tip;
      return why;
    };
    const j = this.ctx.jobFor(this.tid);
    const job = j && jobActive(j);
    const open = th.status === 'open';
    // Ask and Resolve on a resolved thread: reopen first (the server refuses them too).
    for (const m of [this.askMenu, this.resolveMenu]) {
      m.hidden = !open;
      if (!open && m.open) m.open = false;
    }
    setMenuDisabled(this.askMenu, this.busy || !!job);
    for (const m of ['answer', 'fix']) set(this.askMenu.querySelector(`[data-key="${m}"]`), m, ASK_ITEM[m][1]);
    this.askMenu.querySelector('[data-key="fix"]').hidden = th.intent === 'question';
    const noResolve = whyNot(th, 'resolve');
    setMenuDisabled(this.resolveMenu, this.busy || !!noResolve);
    this.resolveMenu.title = open ? noResolve : '';
    set(this.replyBtn, 'reply', '');
    // Send shows where it applies, and while a run holds it up.
    this.sendBtn.hidden = !!set(this.sendBtn, 'send', SEND_TIP) && !job;
    this.reopenBtn.hidden = open;
    this.reopenBtn.disabled = this.busy;
    for (const [el, act, tip] of this.pinBtns || []) set(el, act, tip);
    if (this.pickBtn) this.pickBtn.disabled = this.busy;
    this.updatePick();
  }

  // Runs one thread op: true on success, false on failure (shown in the
  // card; the caller toasts it, since the card may be off screen), null
  // when ignored because another request is in flight.
  act(op, body) {
    return this.run(async () => {
      try {
        await this.ctx.act(this.tid, op, body);
        this.setErr(null);
        return true;
      } catch (e) {
        this.setErr(e.message, this.errExtra(e));
        return false;
      }
    });
  }

  // Resolve with kind. draft: the reply box text goes along as the closing
  // comment (the card's own Resolve menu only; a key never sends a draft).
  // As act.
  async resolve(kind, { draft = false } = {}) {
    const text = draft && kind !== 'discarded' ? this.box.value.trim() : '';
    const payload = { kind };
    if (kind === 'code-change') {
      const c = this.th.suggestCommit;
      payload.commit = c || (this.ctx.mode() === 'worktree' ? 'worktree' : undefined);
    }
    if (text) payload.body = text;
    const ok = await this.act(kind === 'discarded' ? 'discard' : 'resolve', kind === 'discarded' ? {} : payload);
    if (ok && text) {
      this.box.value = '';
      this.autosize();
    }
    return ok;
  }

  // Ask Claude: true when the job was queued, false when the server
  // refused it (the error, and for the dirty-file guard a 'Fix anyway',
  // show in the card, scrolled into view), null when ignored.
  ask(mode, force) {
    return this.run(async () => {
      try {
        this.setErr(null);
        await this.ctx.ask(this.tid, mode, !!force);
        return true;
      } catch (e) {
        // The dirty-file guard (the one refusal the server marks `force`):
        // offer an inline override for Fix.
        const canForce = !!(e.data && e.data.force) && !force;
        this.setErr(e.message, { ...this.errExtra(e), canForce, mode });
        if (this.el.isConnected) this.ctx.reveal(this.errEl);
        return false;
      }
    });
  }
}
