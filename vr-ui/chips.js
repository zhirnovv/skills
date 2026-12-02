// Small presentational elements: badges, author names, the thread-count
// badge, diff stats, status letters. One badge primitive (.badge plus a
// tone) carries every status; style.css defines it once.

import { h } from './dom.js';
import { STATUS_LETTER, statusText } from './fmt.js';
import { pinOf, PIN_TEXT, KIND_LABEL } from './model.js';

// tone: neutral | accent | success | warning | danger | claude | me.
// outline: a hairline instead of a fill (anchor states, 'not in this diff').
// count: the round count shape. mono: code-ish text (tool calls, costs).
// cut: free text of any length (a tool call), one line with an ellipsis.
export function badge(text, tone = 'neutral', { outline = false, count = false, mono = false, cut = false, title } = {}) {
  const cls = ['badge', 'tone-' + tone];
  if (outline) cls.push('badge--outline');
  if (count) cls.push('badge--count');
  if (mono) cls.push('badge--mono');
  if (cut) cls.push('badge--text');
  return h('span', { class: cls.join(' '), title }, text);
}

// An author as a plain coloured name: 'you' or 'claude'.
export function authorLabel(a) {
  const cls = a === 'claude' ? 'au au-claude' : a === 'user' ? 'au au-user' : 'au';
  return h('span', { class: cls }, a === 'user' ? 'you' : a || '?');
}

// The words match vr/pin.py's reasons for the same states.
const ANCHOR_TITLES = {
  moved: 'same code, different line numbers',
  changed: 'its lines changed after the comment',
  outdated: 'its lines were removed or rewritten after the comment (or its file was deleted)',
  uncommitted: 'written on uncommitted lines, which this view (commits only) does not show',
};

// Where the commented code is now; nothing when it is where it was.
export function anchorBadge(th) {
  const st = th.anchor && th.anchor.state;
  if (!st || st === 'current') return null;
  let label = st;
  if (st === 'moved' && th.lines && th.anchor.lines) label = `moved from L${th.lines[0]}`;
  return badge(label, st === 'moved' || st === 'uncommitted' ? 'neutral' : 'warning', { outline: true, title: ANCHOR_TITLES[st] });
}

// The one word for where a thread stands: whose turn it is while open, the
// resolution once resolved. The status line uses the same text.
export function turnText(th) {
  if (th.broken) return 'Broken file';
  if (th.status === 'resolved') {
    const r = th.resolution || {};
    const kind = KIND_LABEL[r.kind] || KIND_LABEL.manual;
    const by = r.by === 'claude' ? ' · Claude' : r.by && r.by !== 'user' ? ` · ${r.by}` : '';
    return kind + by;
  }
  if (th.waitingOn === 'user') return 'Your turn';
  if (th.sent) return 'Sent';
  return 'Waiting on Claude';
}

// The turn (open) or resolution (resolved) badge. A resolution is never in
// the claude tone, so it can't be mistaken for 'Waiting on Claude'.
export function stateBadge(th) {
  const text = turnText(th);
  if (th.broken) return badge(text, 'danger', { title: th.error });
  if (th.status === 'resolved') {
    const k = (th.resolution || {}).kind;
    return badge(text, k === 'code-change' || k === 'answered' ? 'success' : 'neutral');
  }
  if (th.waitingOn === 'user') return badge(text, 'me');
  if (th.sent) return badge(text, 'neutral', { title: 'Marked for /v:review' });
  return badge(text, 'claude');
}

const PIN_TONE = { outdated: 'warning', orphan: 'accent', lost: 'danger' };

// Not pinned: outdated / orphan / lost, with why. Nothing when pinned.
export function pinBadge(t) {
  const p = pinOf(t);
  if (p === 'pinned') return null;
  const [label, title] = PIN_TEXT[p];
  return badge(label, PIN_TONE[p], { outline: true, title: (t.pin && t.pin.why) || title });
}

// The thread's file or lines are not in the diff shown (card.place
// 'panel'): the row and the card say so the same way.
export function elsewhereBadge(th) {
  const unc = th.anchor && th.anchor.state === 'uncommitted';
  return badge('not in this diff', 'neutral', {
    outline: true,
    title: unc ? 'Written on uncommitted lines; this view shows commits only (worktree shows them)'
      : 'Its file is not part of the diff shown; the compare mode or commits decide what is shown',
  });
}

// The count of one pin state (the unpinned box).
export function pinCountBadge(p, n) {
  return badge(`${n} ${p}`, PIN_TONE[p], { outline: true, title: PIN_TEXT[p][1] });
}

const SVG = 'http://www.w3.org/2000/svg';
function bubble() {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('width', '12');
  s.setAttribute('height', '12');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', 'bubble');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute('d', 'M2.75 2h10.5c.97 0 1.75.78 1.75 1.75v6.5c0 .97-.78 1.75-1.75 1.75H8.4l-3.15 2.8A.75.75 0 0 1 4 14.25V12H2.75C1.78 12 1 11.22 1 10.25v-6.5C1 2.78 1.78 2 2.75 2Z');
  s.appendChild(p);
  return s;
}

// The thread-count badge: the only thread-count UI (tree files and folders,
// diff folder and file headers). counts: model.threadCounts. Toned by the
// most urgent open thread: your turn, then Claude's; resolved-only is a
// quiet outline. Nothing when there are no threads.
export function threadBadge({ open, mine, total }) {
  if (!total) return null;
  if (!open) {
    const b = badge(String(total), 'subtle', { outline: true, count: true, title: total === 1 ? '1 thread, resolved' : `${total} threads, all resolved` });
    b.prepend(bubble());
    return b;
  }
  const title = `${open} open thread${open === 1 ? '' : 's'}${mine ? ` · ${mine} your turn` : ''}`;
  const b = badge(String(open), mine ? 'me' : 'claude', { count: true, title });
  b.prepend(bubble());
  return b;
}

// "+12 −3". cls adds classes to span.cnt; lead goes before the numbers.
export function diffStat(add, del, cls, lead) {
  return h('span', { class: 'cnt' + (cls ? ' ' + cls : '') }, lead || null,
    h('span', { class: 'add' }, `+${add}`), ' ', h('span', { class: 'del' }, `−${del}`));
}

// A file's change size: "+12 −3", or a 'bin' chip for a binary file (git
// counts no lines in one, so +0 −0 would be a claim), or nothing for a
// change without lines (a pure rename, a mode change, an empty file: the
// header's note says which). The tree and the file header both use it.
export function fileStat(meta, cls) {
  if (meta.binary) return badge('bin', 'neutral', { outline: true, mono: true, title: 'Binary file: no line counts' });
  if (!meta.additions && !meta.deletions) return null;
  return diffStat(meta.additions, meta.deletions, cls);
}

// The A/M/D/R/T letter of a changed file; its tooltip says it in words
// (fmt.statusText, from the parsed patch fd when there is one).
export function statusLetterEl(meta, fd) {
  return h('span', { class: 'stl st-' + meta.status, title: statusText(meta, fd) }, STATUS_LETTER[meta.status] || '?');
}
