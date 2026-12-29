// Pure formatting helpers: paths, line ranges, times, keys.

import { h, ltr } from './dom.js';
import { renderMarkdown } from './md.js';

export const STATUS_LETTER = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', 'type-changed': 'T', unmerged: 'U' };

// A rename's old path, when it differs from the new one.
export const renamedFrom = (meta) => (meta.oldPath && meta.oldPath !== meta.path ? meta.oldPath : null);

// A git file mode in words: what the path is.
export const LINK = '120000', PLAIN = '100644';
const MODE_KIND = { [LINK]: 'symlink', 160000: 'submodule' };
const modeKind = (m) => MODE_KIND[m] || 'file';

// A changed file's status in plain words, for the A/M/D/R/T letter's
// tooltip: 'Renamed from internal/metrics/prom.go', 'Type changed (file →
// symlink)', 'Modified (mode 100644 → 100755)'. fd is the parsed patch,
// which has the modes (files.js keeps a type change's on its joined diff).
export function statusText(meta, fd) {
  const from = fd && fd.prevMode, to = fd && fd.mode;
  // An added or deleted path that is not a plain file: what it is ('symlink
  // → default.yaml', its target being its one line), or its mode.
  const said = (word, lines) => {
    const target = ((lines && lines[0]) || '?').replace(/\r?\n$/, '');
    const what = to === LINK ? `symlink → ${target}` : to && to !== PLAIN ? `mode ${to}` : null;
    return what ? `${word} (${what})` : word;
  };
  switch (meta.status) {
    case 'added': return said('Added', fd && fd.additionLines);
    case 'deleted': return said('Deleted', fd && fd.deletionLines);
    case 'renamed': return `Renamed from ${meta.oldPath}`;
    case 'unmerged': return 'Unmerged: a conflict git is waiting for you to resolve';
    case 'type-changed': return from && to ? `Type changed (${modeKind(from)} → ${modeKind(to)})` : 'Type changed';
    case 'modified': return from && to && from !== to ? `Modified (mode ${from} → ${to})` : 'Modified';
    default: return meta.status;
  }
}

export function baseName(p) {
  return (p || '').split('/').pop();
}

export function dirOf(p) {
  return p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
}

// Longest shared directory prefix (whole segments), e.g. "frontend/packages/app/".
export function commonDir(dirs) {
  if (dirs.length < 2) return '';
  let parts = dirs[0] ? dirs[0].split('/') : [];
  for (const d of dirs.slice(1)) {
    const q = d ? d.split('/') : [];
    let i = 0;
    while (i < parts.length && i < q.length && parts[i] === q[i]) i++;
    parts = parts.slice(0, i);
  }
  return parts.length ? parts.join('/') + '/' : '';
}

// dir relative to the shared prefix pre (S.commonDir).
export function relDir(dir, pre) {
  if (pre && (dir + '/').startsWith(pre)) return (dir + '/').slice(pre.length) || './';
  return dir ? dir + '/' : '/';
}

// A folder on its own (status line, yank): 'app/', the root as '/', as
// the tree and folder headers label it.
export function dirText(dir) {
  return relDir(dir || '', '');
}

// Folder header: shared prefix dimmed, the part that differs in bold.
export function dirLabel(dir, pre) {
  return [pre ? h('span', { class: 'pre' }, ltr(pre)) : null, h('b', null, ltr(relDir(dir, pre)))];
}

// '3–5' as shown; ascii: '3-5', for text that is copied out.
export function rangeText(lines, { ascii = false } = {}) {
  if (!lines) return '';
  return lines[0] === lines[1] ? `${lines[0]}` : `${lines[0]}${ascii ? '-' : '–'}${lines[1]}`;
}

export function shortSha(s) {
  return s ? s.slice(0, 7) : '';
}

export function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const now = new Date();
  // 'numeric' hours: '7:03 AM' (or '07:03' where the locale pads them).
  const hm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return hm;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + hm;
}

// One-line plain text from a Markdown body, as the card renders it (links
// become their text, emphasis drops), with each code block shown as ' … '.
export function plainText(md, n) {
  const box = document.createElement('div');
  box.appendChild(renderMarkdown(md, { tables: true, elements: true, localLink: (url, alt) => (alt === undefined ? document.createElement('span') : document.createTextNode(alt)) }));
  for (const e of box.querySelectorAll('pre, deck-compare, deck-output, deck-diagram, deck-map, deck-source, deck-trace')) e.replaceWith(' … ');
  for (const el of box.querySelectorAll('br, hr')) el.replaceWith(' ');
  for (const el of box.querySelectorAll('p, li, th, td, .md-h')) el.append(' ');
  const s = box.textContent.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// The one hint for every comment box (draft and reply).
const MOD = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform || '') ? 'Cmd' : 'Ctrl';
export const COMPOSE_HINT = `${MOD}+Enter to post · Esc to leave`;

// Thread side (new/old) to the diff library's side (additions/deletions).
export function annSide(side) {
  return side === 'old' ? 'deletions' : 'additions';
}

// Key of one diff line row (keys/cursor.js rows).
export function lineKey(path, side, line) {
  return `l:${path}|${side}|${line}`;
}

// "file.go:3–5": loc is {path, lines, side}; full keeps the whole path, old
// appends " (old)" for old-side locations, ascii joins the range with '-'.
export function locText(loc, { full = false, old = false, ascii = false } = {}) {
  if (loc.scope === 'commit') return (loc.start ? shortSha(loc.start) + '…' : '') + shortSha(loc.commit);
  const p = full ? loc.path : baseName(loc.path);
  if (loc.scope) return p + (loc.scope === 'folder' ? '/' : '') + (old && loc.side === 'old' ? ' (old)' : '');
  return `${p}:${rangeText(loc.lines, { ascii })}${old && loc.side === 'old' ? ' (old)' : ''}`;
}

// Thread ids for a toast: up to max of them, then 'and N more', so a bulk
// action's toast stays one short line.
export function idList(ids, max = 4) {
  const keep = ids.slice(0, ids.length > max ? max - 1 : max);
  const more = ids.length - keep.length;
  return more ? `${keep.join(', ')} and ${more} more` : keep.join(', ');
}

// An absolute path written another way (a trailing slash, './', '..',
// doubled slashes) in its plain form, as git lists worktrees.
export function normPath(p) {
  if (!p) return p;
  const out = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return (p.startsWith('/') ? '/' : '') + out.join('/');
}
