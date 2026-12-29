// Links into the code by name ('src/a.js#createQueue'), from the overview and
// from pages. A name keeps its place when the lines above it change.

import { h, icon } from './dom.js';
import { S, emit, because, codeUrl } from './state.js';
import { get } from './api.js';
import { toast } from './toast.js';
import { target, lineOf } from './overview-model.js';
import { outline } from './structure-model.js';
import { openCode } from './structure.js';
import { showTab } from './fileview.js';
import { lineShown } from './ranges.js';
import { gotoLine } from './keys/cursor.js';

// title: what was clicked, for the way back.
export async function goTo(path, at, title) {
  await because(title, () => openCode(path, 'worktree'));
  await showName(path, at);
}

// The line of the open file that declares a name.
export async function showName(path, at) {
  const wt = S.wt;
  if (S.focus !== path || !S.diff || S.diff.structure) return;
  const f = S.byPath.get(path);
  try {
    const { text = '' } = await get('/api/file', { wt, rev: S.diff.target, path, preview: 1 }, { latest: 'overview-link' });
    if (S.wt !== wt || S.focus !== path || S.surface !== 'code') return;
    const lines = text.split('\n');
    const line = lineOf(at, lines, outline(path, lines));
    if (at && !line) toast(`${at} is no longer in ${path}.`);
    if (!line) return;
    // Lines the diff leaves out are in the source.
    if (!f || !f.fd || f.lazyBlocked || !lineShown(f, 'additions', line)) return showTab('Source', line, true);
    emit('show-diff');
    gotoLine(line);
  } catch (e) {
    if (e.quiet) return;
    if (e.status !== 404) toast(e.message);
    else if (!f) {
      emit('level', 'commits');
      toast(`${path} isn't on this branch.`);
    }
  }
}

// The one way to link to code: the name, and the file it is in.
export function codeLink(code, title, key) {
  if (!code) return null;
  const { path, at, file } = target(code);
  return h('a', { href: codeUrl(path, at), class: 'to-code', title: 'Open ' + path, dataset: { focusKey: key }, onclick(e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    goTo(path, at, title);
  } }, icon('code'), h('code', null, at || file), at ? h('span', null, file) : null);
}
