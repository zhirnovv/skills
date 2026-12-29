// Comment ranges: tint the lines each thread is about, inside each file's
// shadow root, and find line elements there.

import { $, scrollIntoPaneY, paneView, plural } from './dom.js';
import { annSide, lineKey } from './fmt.js';
import { S, emit, because } from './state.js';
import { fileOfThread } from './model.js';
import { revealFile, renderFile } from './files.js';

// The thread under the mouse wins over the one under the keyboard cursor.
export const hot = { mouse: null, key: null };

export function setHot(src, tid) {
  if (hot[src] === tid) return;
  const was = hot.mouse || hot.key;
  hot[src] = tid;
  const now = hot.mouse || hot.key;
  if (was === now) return;
  for (const id of [was, now]) {
    const th = id && S.byId.get(id);
    const f = th && fileOfThread(S, th);
    if (f) paintRanges(f);
  }
}

export function shadowOf(f) {
  const host = f.body.querySelector('diffs-container');
  return host && host.shadowRoot;
}

// The content row of one line of a rendered file (side: additions/deletions).
export function lineEl(f, side, line) {
  const root = shadowOf(f);
  if (!root) return null;
  for (const sel of lineSels(side, line, f.diffStyle === 'split', false)) {
    const el = root.querySelector(sel);
    if (el) return el;
  }
  return null;
}

// @pierre/diffs has no range-highlight API, so a <style> of our own goes into
// the file's shadow root: open threads get a soft tint; the hot one (hovered,
// or under the keyboard cursor) a stronger one; the draft the selection
// colour. Called after every (re)render (files.afterFileRender), since a
// unified/split switch changes the selectors.
export function paintRanges(f) {
  const root = shadowOf(f);
  if (!root) return;
  if (!f.rangeStyle) f.rangeStyle = document.createElement('style');
  if (f.rangeStyle.parentNode !== root) root.appendChild(f.rangeStyle);
  const split = f.diffStyle === 'split';
  const hotId = hot.mouse || hot.key;
  const soft = [], strong = [], draft = [];
  // One tag per gutter cell: threads starting on the same line share it
  // (labelsFor).
  const starts = [];
  for (const th of f.threads || []) {
    const lines = th.anchor && th.anchor.lines;
    if (!lines) continue;
    const isHot = th.id === hotId || th.id === S.openThread;
    if (th.status !== 'open' && !isHot) continue;
    (isHot ? strong : soft).push([annSide(th.side), lines[0], lines[1]]);
    starts.push({ side: annSide(th.side), line: lines[0], id: th.id, hot: isHot });
  }
  f.labels = labelsFor(starts);
  f.tagW = f.labels.some((l) => l.ids.length > 1) ? TAG_W_MULTI : TAG_W;
  const d = S.draft;
  if (d && d.f === f && !d.top && !d.stale) draft.push([d.side, d.start, d.end]);
  const sels = (list, gutter) => list.flatMap(([side, a, b]) => {
    const out = [];
    for (let n = a; n <= Math.min(b, a + MAX_TINT); n++) out.push(...lineSels(side, n, split, gutter));
    return out;
  });
  const rule = (list, gutter, body) => (list.length ? `${sels(list, gutter).join(',')}{${body}}` : '');
  // The T-NNN tag (::after; the library's ::before draws the change bar): a
  // pill in the gutter cell of the thread's first line, on its own side
  // only. The gutter is sticky (no horizontal scroll hides it) and, in a
  // file with tags, reserves TAG_W for it between the hover '+' (GUTTER_PLUS
  // wide, at the left edge) and the line number, so it never covers code or
  // a number and never changes a row's height. Clicks on it are caught in
  // files.js (onTagPointer).
  const labelRules = f.labels.map((l) =>
    `${lineSels(l.side, l.line, split, true).map((x) => x + '::after').join(',')}{content:"${l.text}";` +
    `position:absolute;left:${GUTTER_PLUS}px;right:auto;bottom:auto;top:calc((var(--diffs-line-height, 20px) - 16px) / 2);width:auto;height:16px;padding:0 6px;border-radius:var(--r-full);z-index:2;` +
    'font:600 var(--fs-xs)/16px var(--sans);letter-spacing:0;pointer-events:auto;cursor:pointer;' +
    (l.hot ? 'background:var(--range-bar);color:var(--on-range)}' : 'background:var(--range-tint-hot);color:var(--fg)}'));
  const reserve = `[data-column-number]{padding-left:${GUTTER_PLUS + (f.labels.length ? f.tagW : 0)}px}`;
  const pointer = [...soft, ...strong].length ? `${sels([...soft, ...strong], false).join(',')}{cursor:pointer}` : '';
  f.rangeStyle.textContent = [
    PLUS_RULES,
    FOCUS_RULE,
    THEME_RULE,
    eofRule(f),
    reserve,
    pointer,
    ...labelRules,
    // Inset shadows paint over any line background (added lines included).
    // The gutter's bar is on its right edge, next to the code: the library's
    // change bar (::before) owns the left edge.
    rule(soft, false, 'box-shadow:inset 0 0 0 9999px var(--range-tint)'),
    // A soft range leaves added and deleted code its own colour (the gutter
    // tint and bar still mark it); only the hot range tints over it.
    softChange(soft, strong, split),
    rule(soft, true, 'box-shadow:inset -2px 0 var(--range-bar),inset 0 0 0 9999px var(--range-tint)'),
    rule(strong, false, 'box-shadow:inset 0 0 0 9999px var(--range-tint-hot)'),
    rule(strong, true, 'box-shadow:inset -4px 0 var(--range-bar),inset 0 0 0 9999px var(--range-tint-hot)'),
    rule(draft, false, 'box-shadow:inset 0 0 0 9999px var(--sel-tint)'),
    rule(draft, true, 'box-shadow:inset -4px 0 var(--sel-bar),inset 0 0 0 9999px var(--sel-tint)'),
  ].join('\n');
}

// A patch-only (partial) file always gets a trailing "More unchanged context
// may be available" row from the library, which can't know the file's
// length. The server sends it (files[].newLines): when the last hunk
// already reaches the end, that row is hidden (its gutter cell too); else
// it says how many lines follow, as the rows between hunks do. Once the
// file is expanded (not partial) the library knows and draws none.
function eofRule(f) {
  const hs = f.fd && f.fd.isPartial && f.fd.hunks;
  const last = hs && hs[hs.length - 1];
  const n = f.meta.newLines;
  if (!last || n == null) return '';
  const sel = `[data-separator-last][data-expand-index="${hs.length}"]`;
  const rest = n - (last.additionStart + last.additionCount - 1);
  if (rest <= 0) return `${sel}{display:none}`;
  // The library's text is fixed: hide it (no size) and draw the count.
  return `${sel} [data-unmodified-lines]{font-size:0}` +
    `${sel} [data-unmodified-lines]::after{content:"${plural(rest, 'unmodified line')}";font-size:var(--diffs-font-size, 13px)}`;
}

// The soft ranges' change lines (code cells only): no tint over the diff colour.
// Lines also in a strong (hot) range keep its tint.
function softChange(soft, strong, split) {
  const isStrong = (side, n) => strong.some(([s, a, b]) => s === side && a <= n && n <= b);
  const out = [];
  for (const [side, a, b] of soft) {
    for (let n = a; n <= Math.min(b, a + MAX_TINT); n++) {
      if (isStrong(side, n)) continue;
      // Each selector ends in its last compound: narrow it to change lines.
      for (const sel of lineSels(side, n, split, false)) out.push(sel + '[data-line-type^="change-"]');
    }
  }
  return out.length ? out.join(',') + '{box-shadow:none}' : '';
}

// Room the gutter reserves (px) at its left edge for the hover '+', and in
// files with tags, after it for a tag ('T-038'), or a shared one
// ('T-038 +1') when a line starts more than one thread.
const GUTTER_PLUS = 24;
const TAG_W = 48;
const TAG_W_MULTI = 68;
// A range tints at most this many lines past its first (one selector per
// line: a huge range would make a huge stylesheet).
const MAX_TINT = 400;

// Group thread starts by gutter cell (side, line): one tag each, naming
// the open thread when it is one of them, else the first, with '+N' for
// the others. ids keeps them all, in order, for tagTarget.
function labelsFor(starts) {
  const by = new Map();
  for (const st of starts) {
    const k = `${st.side}:${st.line}`;
    const l = by.get(k) || { side: st.side, line: st.line, ids: [], hot: false };
    l.ids.push(st.id);
    l.hot = l.hot || st.hot;
    by.set(k, l);
  }
  return [...by.values()].map((l) => {
    const id = l.ids.includes(S.openThread) ? S.openThread : l.ids[0];
    return { ...l, id, text: l.ids.length > 1 ? `${id} +${l.ids.length - 1}` : id };
  });
}

// The thread a click on tag l opens: the one it names, or, when that one
// is already open, the next thread on the line (so each click steps
// through them).
export function tagTarget(l) {
  if (l.id !== S.openThread || l.ids.length < 2) return l.id;
  return l.ids[(l.ids.indexOf(l.id) + 1) % l.ids.length];
}

// The library's hover '+' (start a comment): moved from over the line
// number to the gutter's left edge, as an accent square, and shown only on
// the hovered row (the library also leaves it on the selected line, which
// the key cursor always is).
const PLUS_RULES = '[data-gutter-utility-slot]{left:4px;right:auto;justify-content:flex-start;align-items:center}' +
  '[data-column-number]:not([data-hovered]) [data-gutter-utility-slot]{visibility:hidden}' +
  '[data-utility-button]{width:18px;height:18px;margin:0;border-radius:var(--r-sm);background-color:var(--accent);color:var(--on-accent)}';

// The code box scrolls sideways, so Tab stops on it (Chromium focuses a
// scrollable element): the same ring as any control. Focus is on the
// <code> inside the shadow root, out of reach of the page's own rules, and
// its sticky gutter and rows would cover an outline: the ring is a frame
// over its <pre> instead.
const FOCUS_RULE = '[data-code]:focus-visible{outline:none}' +
  'pre:has(> [data-code]:focus-visible){position:relative}' +
  'pre:has(> [data-code]:focus-visible)::after{content:"";position:absolute;inset:0;z-index:5;pointer-events:none;border:2px solid var(--focus)}' +
  // Split view has a code box per side, each a Tab stop: the ring frames
  // the focused one (the two are equal halves of the <pre>).
  'pre[data-diff-type="split"]:has(> [data-deletions]:focus-visible)::after{right:50%}' +
  'pre[data-diff-type="split"]:has(> [data-additions]:focus-visible)::after{left:50%}';

// The code themes (files.js) grey comments below 4.5:1 on a changed line
// (github-dark-dimmed #768390, 3.8:1 even on its own background;
// github-light-high-contrast #66707B, 4.1:1 on an added line): comments
// take the page's muted text instead, AA on plain and tinted rows. Tokens
// carry their colours inline, hence !important. The hunk separators
// ('4 unmodified lines') take the page's --sep-bg / --sep-fg (style.css):
// the dark theme's own are heavy bars with 2.6:1 text.
const THEME_RULE = '[style*="--diffs-token-dark:#768390"]{--diffs-token-dark:var(--fg-subtle)!important}' +
  '[style*="--diffs-token-light:#66707B"]{--diffs-token-light:var(--fg-muted)!important}' +
  '[data-separator]{--diffs-bg-separator:var(--sep-bg)}' +
  '[data-separator-content],[data-expand-button]{color:var(--sep-fg)}';

// The tag under a pointer event in f's diff, if any: the event hit a gutter
// cell that carries a tag, left of the line number.
export function tagAt(f, e) {
  if (!f.labels || !f.labels.length) return null;
  const split = f.diffStyle === 'split';
  for (const n of e.composedPath()) {
    if (!(n instanceof Element) || !n.hasAttribute('data-column-number')) continue;
    const x = e.clientX - n.getBoundingClientRect().left;
    const from = GUTTER_PLUS; // the tag's left edge
    if (x < from || x > from + f.tagW) return null;
    for (const l of f.labels) {
      if (lineSels(l.side, l.line, split, true).some((sel) => n.matches(sel))) return l;
    }
    return null;
  }
  return null;
}

// The library's expanded-context state: per gap (gap i sits above hunk i;
// i = hunks.length is the one after the last hunk) how many lines show
// below the hunk above (fromStart) and above the hunk below (fromEnd). Its
// hunk-separator buttons and the ze / zE keys (expandGaps) change it.
function expandedMap(f) {
  const hr = f.inst && f.inst.hunksRenderer;
  return hr && hr.getExpandedHunksMap ? hr.getExpandedHunksMap() : null;
}

// What of a gap of `size` unchanged lines shows: `top` lines under the
// hunk above, `bottom` over the hunk below, the rest hidden behind a
// separator. The library's own rule (virtualDiffLayout getExpandedRegion):
// nothing while the file is still a patch (isPartial: expanding loads the
// whole file first); a gap of collapsedContextThreshold lines or fewer
// shows whole; the gap after the last hunk only grows from its top.
function gapShown(f, map, i, size) {
  if (size <= 0 || f.fd.isPartial) return { top: 0, bottom: 0 };
  const threshold = (f.inst && f.inst.options.collapsedContextThreshold) ?? 1;
  const r = (map && map.get(i)) || {};
  const top = Math.min(Math.max(r.fromStart || 0, 0), size);
  const bottom = i === f.fd.hunks.length ? 0 : Math.min(Math.max(r.fromEnd || 0, 0), size);
  if (size <= threshold || top + bottom >= size) return { top: size, bottom: 0 };
  return { top, bottom };
}

// A rendered file's diff lines in unified order (both sides), from its
// hunks and the unchanged lines expanded around them: what the key cursor
// walks, and what a mouse selection spans. Each row's `run` numbers the
// block it is in: lines shown with no hidden ones between them (a hunk,
// with whatever was expanded next to it). The gaps still hiding lines are
// kept too (fileGaps).
const lineCache = new WeakMap();
export function fileLineRows(f) {
  return lineData(f).rows;
}

// The gaps of f that still hide lines, top to bottom: {index (the
// library's hunk index for expandHunk), hidden (lines), above, below (the
// runs either side; null at the file's start or end)}.
export function fileGaps(f) {
  return lineData(f).gaps;
}

function lineData(f) {
  const fd = f.fd;
  const map = expandedMap(f);
  const sig = [f.meta.path, fd.isPartial, fd.hunks.map((x) => x.unifiedLineCount).join(','),
    map ? [...map].map(([k, v]) => `${k}:${v.fromStart}:${v.fromEnd}`).join(',') : ''].join('|');
  const c = lineCache.get(fd);
  if (c && c.sig === sig) return c;
  const rows = [], gaps = [];
  const path = f.meta.path;
  let chg = 0, run = 0;
  let o = 1, n = 1; // the next line on each side
  // A context line is on both sides: keyed by its new line, with its old
  // one kept (oline) for a selection on the old side.
  const ctx = () => {
    rows.push({ kind: 'line', f, side: 'additions', line: n, oline: o, ctx: true, run, chg: 0, key: lineKey(path, 'additions', n) });
    o++;
    n++;
  };
  const gap = (i, size) => {
    const { top, bottom } = gapShown(f, map, i, size);
    for (let k = 0; k < top; k++) ctx();
    const hidden = size - top - bottom;
    if (hidden > 0) {
      const above = rows.length ? run : null;
      run++;
      gaps.push({ index: i, hidden, above, below: i === fd.hunks.length ? null : run });
      o += hidden;
      n += hidden;
    }
    for (let k = 0; k < bottom; k++) ctx();
  };
  // Where a hunk side starts: git writes a side with no lines as starting
  // at the line before it.
  const first = (start, count) => (count === 0 ? start + 1 : start);
  fd.hunks.forEach((hk, i) => {
    const so = first(hk.deletionStart, hk.deletionCount), sn = first(hk.additionStart, hk.additionCount);
    gap(i, sn - n);
    o = so;
    n = sn;
    for (const part of hk.hunkContent) {
      if (part.type === 'context') {
        for (let k = 0; k < part.lines; k++) ctx();
      } else {
        chg++;
        for (let k = 0; k < part.deletions; k++, o++) rows.push({ kind: 'line', f, side: 'deletions', line: o, run, chg, del: true, key: lineKey(path, 'deletions', o) });
        for (let k = 0; k < part.additions; k++, n++) rows.push({ kind: 'line', f, side: 'additions', line: n, run, chg, add: true, key: lineKey(path, 'additions', n) });
      }
    }
  });
  if (fd.hunks.length) {
    // After the last hunk: a patch knows the file's length only from the
    // server (newLines, as eofRule); a whole file from its lines.
    const rest = fd.isPartial
      ? (f.meta.newLines != null ? f.meta.newLines - (n - 1) : 0)
      : fd.additionLines.length && fd.deletionLines.length ? Math.min(fd.additionLines.length - (n - 1), fd.deletionLines.length - (o - 1)) : 0;
    gap(fd.hunks.length, rest);
  }
  const data = { sig, rows, gaps };
  lineCache.set(fd, data);
  return data;
}

// Whether f's diff shows line `line` of side: in a hunk, or in unchanged
// lines expanded next to one (a Set per side, kept with the rows).
export function lineShown(f, side, line) {
  const d = lineData(f);
  if (!d.shown) {
    d.shown = { additions: new Set(), deletions: new Set() };
    for (const r of d.rows) for (const s of ['additions', 'deletions']) d.shown[s].add(sideLine(r, s));
  }
  return d.shown[side].has(line);
}

// A row's line number on one side, or null when the row has none there
// (an added line on the old side, a deleted one on the new).
export function sideLine(r, side) {
  if (side === 'deletions') return r.del ? r.line : r.ctx ? r.oline : null;
  return r.del ? null : r.line;
}

// The lines on `side` between two diff lines (each {side, line}, either
// order), as [start, end]; null when either is not a hunk line. A drag
// from deleted lines into added ones selects both: a comment anchors to
// one side, so it takes that side's part.
export function sideSpan(f, from, to, side) {
  const rows = fileLineRows(f);
  const at = (p) => rows.findIndex((r) => sideLine(r, p.side) === p.line);
  const a = at(from), b = at(to);
  if (a < 0 || b < 0) return null;
  const lines = rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => sideLine(r, side)).filter((n) => n != null);
  return lines.length ? [Math.min(...lines), Math.max(...lines)] : null;
}

// The text of one line of f on a side, as the parsed diff holds it, or null
// when the diff does not show that line (a patch-only file holds its hunks'
// lines only; a whole file, every line).
export function lineText(f, side, n) {
  const fd = f.fd;
  if (!fd || n < 1) return null;
  const del = side === 'deletions';
  const lines = del ? fd.deletionLines : fd.additionLines;
  if (!fd.isPartial) return lines[n - 1] ?? null;
  for (const hk of fd.hunks) {
    const s = del ? hk.deletionStart : hk.additionStart;
    const c = del ? hk.deletionCount : hk.additionCount;
    if (n >= s && n < s + c) return lines[(del ? hk.deletionLineIndex : hk.additionLineIndex) + n - s] ?? null;
  }
  return null;
}

// Where lines start..end of `from` (a file as it was) are in `to` (the same
// file rebuilt from a new diff), on one side: the run of identical lines
// nearest their old place, as [start, end]; null when the old lines were
// not all shown or the new diff shows no such run.
export function followLines(from, to, side, start, end) {
  const want = [];
  for (let n = start; n <= end; n++) {
    const t = lineText(from, side, n);
    if (t == null) return null;
    want.push(t);
  }
  return findLines(want, to, side, start);
}

// Where the lines want (their text) are in to's diff, the run nearest to
// start: [first, last], or null.
export function findLines(want, to, side, start) {
  const fd = to.fd;
  if (!fd) return null;
  const del = side === 'deletions';
  // The new side's shown lines: every line of a whole file, else the hunks'.
  const spans = fd.isPartial
    ? fd.hunks.map((hk) => (del ? [hk.deletionStart, hk.deletionCount] : [hk.additionStart, hk.additionCount]))
    : [[1, (del ? fd.deletionLines : fd.additionLines).length]];
  let best = null;
  for (const [s, c] of spans) {
    for (let p = s; p + want.length <= s + c; p++) {
      if (!want.every((t, i) => lineText(to, side, p + i) === t)) continue;
      if (best == null || Math.abs(p - start) < Math.abs(best - start)) best = p;
    }
  }
  return best == null ? null : [best, best + want.length - 1];
}

// Content rows carry data-line; gutter cells data-column-number. Unified view
// mixes both sides in one column: a deletion row holds the old number, every
// other row the new one (a context row's old number is data-alt-line).
function lineSels(side, n, split, gutter) {
  const attr = gutter ? 'data-column-number' : 'data-line';
  if (split) return [`[data-${side}] [${attr}="${n}"]`];
  if (side === 'deletions') {
    const out = [`[${attr}="${n}"][data-line-type="change-deletion"]`];
    if (!gutter) out.push(`[data-alt-line="${n}"][data-line-type="context"]`);
    return out;
  }
  return [`[${attr}="${n}"]:not([data-line-type="change-deletion"])`];
}

// Scroll the diff to a thread's lines (or its file when they aren't shown).
// Files rendering above shift the layout: re-scroll until it settles.
export function showCode(tid) {
  const th = S.byId.get(tid);
  if (!th) return;
  if (th.scope) return emit('structure-path', th);
  if (S.surface !== 'code') return because(tid, () => emit('structure-code', () => showCode(tid)));
  const f = fileOfThread(S, th);
  if (!f) return;
  because(tid, () => revealFile(f));
  renderFile(f);
  // The tree highlight (and the diff cursor, unless already in the file) follow.
  emit('file-cursor', f, { keepThread: true });
  // Stacked layout: the page is what scrolls, and going to the code would
  // pull it away from the thread list; only the diff window goes there.
  const center = $('#center');
  if (paneView(center).el !== center && S.layout.win !== 'diff') return;
  const ls = th.anchor && th.anchor.lines;
  const side = annSide(th.side);
  const find = () => (!ls || !f.threads.includes(th) ? f.sec : lineEl(f, side, ls[0]));
  let tries = 0, lastTop = null, stable = 0;
  const go = () => {
    const el = find();
    if (!el) {
      if (tries++ < 30) requestAnimationFrame(go);
      return;
    }
    const top = el.getBoundingClientRect().top;
    if (lastTop !== null && Math.abs(top - lastTop) < 2) stable++;
    else stable = 0;
    if (el === f.sec) f.sec.scrollIntoView({ block: 'start' });
    else scrollIntoPaneY($('#center'), el, 'center');
    lastTop = el.getBoundingClientRect().top;
    if (stable < 3 && tries++ < 40) setTimeout(go, 60);
  };
  go();
}
