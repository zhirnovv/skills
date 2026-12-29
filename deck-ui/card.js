// Thread cards: built once per thread id and updated in place, so a text
// selection or a focused button survives live updates. Deck only shows a
// thread and keeps it on its code; answers come from the terminal. A card is the body of an open thread in the threads panel: it
// sits under the thread's row, which is its header (id, location, status),
// so the card itself has no head and no collapse control.

import { h, put, retryBtn, setTip, tipText } from './dom.js';
import { rangeText, shortSha, fmtTime, baseName } from './fmt.js';
import { pinOf, isUnpinned, whyNotRepin, repinLines, KIND_LABEL, PIN_TEXT } from './model.js';
import { badge, authorLabel, anchorBadge, pinBadge, elsewhereBadge } from './chips.js';
import { commentBody } from './comment.js';
import { on } from './state.js';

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
// the same window 'as written' shows, around where the lines were. deck show
// --now gives an agent the same (cli.now_view).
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

// Event chips on a comment; 'resolve' is labelled from the resolution.
const EV = {
  sent: 'Sent', // legacy
  reopen: 'Reopened',
  repin: 'Repinned',
  'ask-answer': 'Asked', // legacy: written by removed background jobs
  'ask-fix': 'Asked to fix', // legacy
  late: 'Before your reply', // legacy
};

// ---------------------------------------------------------------------------

// ctx (actions.cardCtx): mode, act, fetchFile, op(tid, op, body, okMsg), pick(th) /
// whyNotPick(th) (lines selected in the diff to repin to,
// model.repinPick) and repinTo(tid, pick).
//
// A card does one thing at a time: while a repin
// is in flight (this.busy) its buttons are disabled and a second request
// (a double click, a repeated key) is ignored.
export class Card {
  constructor(tid, ctx) {
    this.tid = tid;
    this.ctx = ctx;
    this.view = 'written';
    this.place = null; // 'diff' | 'ghost' | 'panel' | 'unplaced' (files.placeThreads)
    this.err = null; // {msg, status}
    this.busy = false;
    this.codeSeq = 0; // renderCode calls: a load answers only the latest
    this.el = h('div', { class: 'card', dataset: { tid } });
    this.code = h('div', { class: 'c-code' });
    this.warn = h('div', { class: 'c-pin', hidden: true });
    this.conv = h('div', { class: 'c-conv' });
    this.bodies = new Map(); // comment id -> {text, el}
    this.errEl = h('div', { class: 'c-err', hidden: true });
    this.body = h('div', { class: 'c-body' }, this.code, this.warn, this.conv, this.errEl);
    this.el.append(this.body);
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

  setBusy(on) {
    this.busy = on;
    this.el.setAttribute('aria-busy', String(on));
    if (this.th) this.updateBtns();
  }

  setErr(msg, extra) {
    this.err = msg ? { msg, ...(extra || {}) } : null;
    this.renderErr();
  }

  // What an ApiError adds to the card's error: its status.
  errExtra(e) {
    return { status: e.status };
  }

  // After the server is reachable again: an error that only said it was
  // not (ApiError status 0) no longer holds.
  clearConnectionError() {
    if (this.err && this.err.status === 0) this.setErr(null);
  }

  // A new list hands every card its thread: one that is unchanged keeps
  // its excerpt, pin row and comments as they are (a text selection and the
  // focused button survive); only the buttons update in place.
  update(th) {
    const sig = JSON.stringify(th);
    const changed = sig !== this.sig;
    // An error about the old state goes once
    // the card shows the new one.
    if (this.th && this.err && th.status !== this.th.status) this.setErr(null);
    this.th = th;
    this.sig = sig;
    if (changed) {
      this.el.classList.toggle('resolved', th.status === 'resolved');
      this.renderCode();
      this.renderWarn();
      this.renderConv();
    }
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
      h('button', { class: this.view === 'written' ? 'on' : '', 'aria-pressed': String(this.view === 'written'), 'data-action': 'thread.writtenNow', dataset: { tip: 'The code as it was when the comment was written' }, onclick: () => this.setView('written') }, 'As written'),
      h('button', { class: this.view === 'now' ? 'on' : '', 'aria-pressed': String(this.view === 'now'), 'data-action': 'thread.writtenNow', dataset: { tip: 'The code as it is now, diffed against as written' }, onclick: () => this.setView('now') }, 'Now'));
    return h('div', { class: 'mini-label' + (cls ? ' ' + cls : '') },
      h('span', null, 'Code'), seg, this.anchorChip(), h('span', { class: 'mini-what', title: text }, text), extra || null);
  }

  // Where the code is now. When the thread is not pinned the pin word
  // (deck/pin.py: outdated / orphan / lost) is the one that holds, resolved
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
    // A thread on a binary file (deck no longer takes new ones) has no lines:
    // its stored snippet is raw bytes.
    if (th.scope === 'commit') {
      const label = (th.start ? shortSha(th.start) + '…' : '') + shortSha(th.commit);
      put(this.code, h('div', { class: 'mini-label' }, th.start ? 'Range' : 'Commit',
        h('span', { class: 'mini-what', title: th.commit }, label + ' · ' + (th.subject || ''))));
      return;
    }
    if (th.scope) {
      put(this.code, h('div', { class: 'mini-label' }, th.scope === 'folder' ? 'Folder' : 'File',
        h('span', { class: 'mini-what', title: th.path }, th.path)));
      return;
    }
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

  // Not pinned (deck/pin.py): say why, then the ways out, in one layout for
  // every pin state: the reason on its own line, the buttons together
  // below it. The row above (the card's head) already shows the pin badge;
  // 'not in this diff' joins the reason here, because the row then shows
  // the pin state instead.
  renderWarn() {
    const th = this.th;
    const p = pinOf(th);
    if (th.broken || th.status !== 'open' || p === 'pinned') {
      put(this.warn);
      this.warn.hidden = true;
      this.repinBtn = null;
      this.pickBtn = null;
      return;
    }
    this.warn.hidden = false;
    const tid = this.tid;
    const lines = repinLines(th);
    this.repinBtn = lines ? h('button', { class: 'btn sm' + (th.pin.repinTo ? ' primary' : ''), 'data-action': 'thread.repin',
      onclick: () => this.ctx.op(tid, 'repin', { lines, path: th.pin.path }, `${tid} repinned`) }, `Repin to L${rangeText(lines)}`) : null;
    // Lines you pick: select them in the diff (the comment draft's range),
    // then this pins the thread there (updatePick keeps it current).
    this.pickBtn = h('button', { class: 'btn sm', 'data-action': 'thread.repinSelection', onclick: () => this.repinToPick() }, 'Repin to selection');
    const c = p === 'outdated' && th.suggestCommit;
    put(this.warn,
      h('div', { class: 'c-pin-why' },
        this.place === 'panel' ? elsewhereBadge(th) : null,
        h('span', { class: 'why' }, th.pin.why || PIN_TEXT[p][1], c ? ` (${c === 'worktree' ? 'uncommitted change' : 'by ' + c})` : '')),
      h('div', { class: 'c-pin-acts' }, this.repinBtn, this.pickBtn));
    this.updateBtns();
  }

  // Repin to selection: enabled while the diff holds lines that fit
  // (model.repinPick) and the thread may be repinned, and labelled with them.
  updatePick() {
    const b = this.pickBtn;
    if (!b) return;
    const why = whyNotRepin(this.th);
    const pick = !why && this.ctx.pick(this.th);
    b.textContent = pick ? `Repin to ${pick.path === this.th.path ? '' : baseName(pick.path) + ':'}L${rangeText(pick.lines)}` : 'Repin to selection';
    setTip(b, pick ? `The lines selected in the diff: ${pick.path}:${rangeText(pick.lines)}`
      : why || `${this.ctx.whyNotPick(this.th)} (Drag across line numbers, or select them with the visual keys.)`);
    b.classList.toggle('primary', !!pick);
    b.setAttribute('aria-disabled', String(!pick));
  }

  repinToPick() {
    const pick = !whyNotRepin(this.th) && this.ctx.pick(this.th);
    if (!pick) return this.setErr(tipText(this.pickBtn));
    return this.ctx.repinTo(this.tid, pick);
  }

  // Kept while its text is the same, so an update doesn't reset a diagram or
  // a compare someone is using.
  said(id, body) {
    const had = this.bodies.get(id);
    if (had?.text === body) return had.el;
    const el = commentBody(body);
    this.bodies.set(id, { text: body, el });
    return el;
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
        return h('div', { class: 'cm' + (c.author === 'agent' ? ' cm-agent' : '') + (body ? '' : ' cm-ev') },
          h('div', { class: 'cm-h' },
            authorLabel(c.author),
            h('span', { class: 'muted small', title: c.at }, fmtTime(c.at)),
            ev,
            c.run ? badge(c.run, 'neutral', { mono: true }) : null), // legacy: a headless job's run id
          body ? this.said(c.id, body) : null);
      }),
    );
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
      h('button', { class: 'btn sm ghost', title: 'Dismiss', disabled: this.busy, onclick: () => this.setErr(null) }, '×'),
    );
  }

  // The only writer of the buttons' disabled state: off while a request is
  // in flight (busy), else by why the thread can't be repinned.
  updateBtns() {
    const th = this.th;
    for (const b of this.errEl.querySelectorAll('button')) b.disabled = this.busy;
    if (th.broken) return;
    const why = whyNotRepin(th);
    if (this.repinBtn) {
      this.repinBtn.disabled = this.busy || !!why;
      setTip(this.repinBtn, why || `Pin it to ${th.pin.path}:${rangeText(repinLines(th))} as the code is now`);
    }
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
}
