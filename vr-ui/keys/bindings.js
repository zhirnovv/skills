// Every key binding. The help (?) and the which-key popup are generated
// from this table, so a binding's description is its documentation.

import { $, paneView, LINE_H as ROW_H } from '../dom.js';
import { S } from '../state.js';
import { pinOf, repinLines, repinPick, whyNotPick, whyNoRepin } from '../model.js';
import { toast } from '../toast.js';
import { setSort } from '../files.js';
import { refresh } from '../data.js';
import { SEND, VERIFY, UPDATE, reopenThread, resolveThread, threadOp, repinToPick, threadAction } from '../actions.js';
import { setStyle } from '../controls.js';
import { toggleMax, togglePane } from '../layout.js';
import { L } from './state.js';
import { map } from './dispatch.js';
import { toggleHelp } from './hud.js';
import {
  diffMove, seek, isHunk, isChange, isFile, isFolder, repaint, foldFile, foldFolder, foldAll,
  viewedAtCursor, folderViewedAtCursor, comment, enterVisual, swapVisual, yank, visualRange, exitVisual, expandAtCursor,
} from './cursor.js';
import {
  down, halfPage, edge, enter, escape, nextThread, withThread, reply, resolve, ask, toggleView,
  cycleFilter, winStep, treeRight, treeLeft, findFile, compare,
} from './lists.js';

let done = false;

export function defineBindings() {
  if (done) return;
  done = true;

  // Move
  map(['j', '<Down>'], 'Move', 'down', (n) => down(n), { modes: 'nv' });
  map(['k', '<Up>'], 'Move', 'up', (n) => down(-n), { modes: 'nv' });
  map('<C-d>', 'Move', 'half a page down', (n) => halfPage(1, n), { modes: 'nv' });
  map('<C-u>', 'Move', 'half a page up', (n) => halfPage(-1, n), { modes: 'nv' });
  map('<C-e>', 'Move', 'scroll down (cursor stays)', (n) => scrollDiff(3 * ROW_H * n), { modes: 'nv', win: ['diff'] });
  map('<C-y>', 'Move', 'scroll up (cursor stays)', (n) => scrollDiff(-3 * ROW_H * n), { modes: 'nv', win: ['diff'] });
  // A count means a line of the file in the diff, a row in the lists.
  map('gg', 'Move', 'first row; {n}gg: line n of this file', (n, had) => edge(false, n, had), { modes: 'nv', win: ['diff'] });
  map('G', 'Move', 'last row; {n}G: line n of this file', (n, had) => edge(true, n, had), { modes: 'nv', win: ['diff'] });
  map('gg', 'Move', 'first row; {n}gg: row n of the list', (n, had) => edge(false, n, had), { win: ['tree', 'threads'] });
  map('G', 'Move', 'last row; {n}G: row n of the list', (n, had) => edge(true, n, had), { win: ['tree', 'threads'] });
  map('}', 'Move', 'next hunk', (n) => diffMove(seek(isHunk, 1, n)), { modes: 'nv', win: ['diff'] });
  map('{', 'Move', 'previous hunk', (n) => diffMove(seek(isHunk, -1, n)), { modes: 'nv', win: ['diff'] });
  map(']c', 'Move', 'next change', (n) => diffMove(seek(isChange, 1, n)), { modes: 'nv', win: ['diff'] });
  map('[c', 'Move', 'previous change', (n) => diffMove(seek(isChange, -1, n)), { modes: 'nv', win: ['diff'] });
  map([']f', ']]'], 'Move', 'next file', (n) => diffMove(seek(isFile, 1, n), 'top'), { win: ['diff'] });
  map(['[f', '[['], 'Move', 'previous file', (n) => diffMove(seek(isFile, -1, n), 'top'), { win: ['diff'] });
  map(']d', 'Move', 'next folder', (n) => diffMove(seek(isFolder, 1, n), 'top'), { win: ['diff'] });
  map('[d', 'Move', 'previous folder', (n) => diffMove(seek(isFolder, -1, n), 'top'), { win: ['diff'] });
  map('zz', 'Move', 'scroll: cursor to center', () => repaint('center'), { modes: 'nv', win: ['diff'] });
  map('zt', 'Move', 'scroll: cursor to top', () => repaint('top'), { modes: 'nv', win: ['diff'] });
  map('zb', 'Move', 'scroll: cursor to bottom', () => repaint('bottom'), { modes: 'nv', win: ['diff'] });

  // Files & folds
  map('za', 'Files', 'toggle the file (on a folder row: the folder; a large file: load its diff)', () => foldFile('toggle'), { win: ['diff'] });
  map('zo', 'Files', 'open the file (a large file: load its diff)', () => foldFile('open'), { win: ['diff'] });
  map('zc', 'Files', 'close the file', () => foldFile('close'), { win: ['diff'] });
  map('zA', 'Files', 'toggle the folder', () => foldFolder('toggle'), { win: ['diff'] });
  map('zO', 'Files', 'open the folder', () => foldFolder('open'), { win: ['diff'] });
  map('zC', 'Files', 'close the folder', () => foldFolder('close'), { win: ['diff'] });
  map('ze', 'Files', "show the unchanged lines hidden next to the cursor's block (a file header: all of them)", () => expandAtCursor(false), { modes: 'nv', win: ['diff'] });
  map('zE', 'Files', "show all of the file's hidden lines", () => expandAtCursor(true), { modes: 'nv', win: ['diff'] });
  map('zM', 'Files', 'close everything', () => foldAll(true));
  map('zR', 'Files', 'open everything (viewed files stay shut)', () => foldAll(false));
  map('x', 'Files', 'toggle viewed (a folder row: all its files; marking goes on to the next file)', () => viewedAtCursor(), { win: ['diff', 'tree'] });
  map('X', 'Files', 'toggle viewed for the whole folder', () => folderViewedAtCursor(), { win: ['diff', 'tree'] });

  // Comment
  map(['c', 'i'], 'Comment', 'comment on the line / selection (reopens a draft there) · files: on the file · threads: reply', () => comment(), { modes: 'nv' });
  map(['V', 'v'], 'Comment', 'visual line selection (again: leave it)', () => enterVisual(), { modes: 'nv', win: ['diff'] });
  map('o', 'Comment', 'jump to the other end of the selection', () => swapVisual(), { modes: 'v', win: ['diff'] });
  map('yy', 'Comment', "yank path:line · files: the path · threads: the thread's path:range and id", () => yank());
  map('y', 'Comment', 'yank path:range', () => yank(), { modes: 'v' });
  map('<Esc>', 'Comment', 'leave visual / close menu / discard draft (twice if it has text) / let go of the thread the keys act on', () => escape(), { modes: 'nv' });

  // Threads
  map('<CR>', 'Threads', "diff: open/close the thread on this line, or fold a header (a large file: load it) · tree: open · list: go to the thread's code", () => enter());
  map(['n', ']t'], 'Threads', 'next thread', (n) => nextThread(1, n), { win: ['diff', 'threads'] });
  map(['N', '[t'], 'Threads', 'previous thread', (n) => nextThread(-1, n), { win: ['diff', 'threads'] });
  map('r', 'Threads', 'reply', () => withThread((t, c) => reply(t, c)));
  map('sf', 'Threads', 'resolve: fixed', () => resolve('code-change'));
  map('sa', 'Threads', 'resolve: answered', () => resolve('answered'));
  map('sw', 'Threads', "resolve: won't fix", () => resolve('wontfix'));
  map('sm', 'Threads', 'resolve: no reason', () => resolve('manual'));
  map('u', 'Threads', 'reopen', () => withThread((t) => (t.status === 'open' ? toast(`${t.id} is already open.`) : reopenThread(t.id))));
  map('aa', 'Threads', 'ask Claude: answer', () => ask('answer'));
  map('af', 'Threads', 'ask Claude: fix (edits, never commits)', () => ask('fix'));
  map('av', 'Threads', 'ask Claude: verify an outdated thread', () => ask('verify'));
  map('at', 'Threads', 'ask Claude: triage an orphan or lost thread (repin / discard / keep)', () => ask('triage'));
  map('p', 'Threads', "repin the thread to where its code is now (or to the comment draft's lines)", () => withThread((t) => threadAction(t, 'repin', () => {
    // Lines picked in the diff win (an unpinned thread's card offers them too).
    const pick = pinOf(t) !== 'pinned' && repinPick(S, t);
    if (pick) return repinToPick(t.id, pick);
    const lines = repinLines(t);
    if (!lines) return toast(whyNoRepin(t));
    const at = (t.anchor && t.anchor.state) || t.pin.anchorState || 'current';
    if (pinOf(t) === 'pinned' && !t.pin.repinTo && at === 'current') return toast(`${t.id} is already pinned to its code.`);
    threadOp(t.id, 'repin', { lines, path: t.pin.path }, `${t.id} repinned`);
  })));
  map('p', 'Threads', 'repin the open thread to the selected lines', () => {
    const t = S.openThread && S.byId.get(S.openThread);
    if (!t) return toast('Open the thread first (Enter on it), then select the lines to pin it to.');
    const r = visualRange();
    const why = whyNotPick(S, t, r);
    if (why) return toast(why);
    threadAction(t, 'repin', () => {
      exitVisual();
      repinToPick(t.id, repinPick(S, t, r));
    });
  }, { modes: 'v', win: ['diff'] });
  map('dd', 'Threads', 'clear an unpinned thread: resolve as discarded', () => withThread((t) => threadAction(t, 'discard', () => resolveThread(t.id, 'discarded'))));
  map('S', 'Threads', 'send to Claude (for /v:review)', () => withThread((t) => threadAction(t, 'send', () => threadOp(t.id, 'sent', {}, `Sent ${t.id} to Claude`))));
  map('w', 'Threads', 'toggle as written / now', () => toggleView());
  map('f', 'Threads', 'next thread filter', () => cycleFilter(1));
  map('F', 'Threads', 'previous thread filter', () => cycleFilter(-1));

  // Windows
  map('<C-h>', 'Windows', 'window left (files ← diff ← threads)', () => winStep(-1), { modes: 'nv' });
  map('<C-l>', 'Windows', 'window right', () => winStep(1), { modes: 'nv' });
  map(['l', 'o'], 'Windows', 'files: open folder / file · threads: open the thread / jump to its code', () => (L.win === 'tree' ? treeRight() : enter()), { win: ['tree', 'threads'] });
  map('h', 'Windows', 'files: close folder / go to its folder', () => treeLeft(), { win: ['tree'] });
  map(['/', '<Space>f'], 'Windows', 'filter files (Enter: done, Esc: leave)', () => findFile());
  // Handled by a capture listener (index.js), so it works in text boxes too.
  map('<S-Esc>', 'Windows', 'maximize the focused zone / restore (works in text boxes too)', () => toggleMax(), { displayOnly: true });

  // Leader
  map('<Space>e', 'Leader', 'show / hide the file tree (the keys stay in their window, unless it is the one hidden)', () => togglePane('tree'));
  map('<Space>t', 'Leader', 'show / hide the thread list (the keys stay in their window, unless it is the one hidden)', () => togglePane('threads'));
  map('<Space>d', 'Leader', 'unified / split diff', () => setStyle(S.diffStyle === 'split' ? 'unified' : 'split'));
  map('<Space>r', 'Leader', 'refresh', () => refresh());
  map('<Space>v', 'Leader', 'sort files: A–Z / not yet viewed first', () => setSort(S.sort === 'viewed' ? 'path' : 'viewed'));
  map('<Space>s', 'Leader', 'send open threads waiting on Claude (skips your turn)', () => SEND.run());
  map('<Space>a', 'Leader', "ask Claude to verify every outdated open thread (not those Claude answered last)", () => VERIFY.run());
  map('<Space>u', 'Leader', 'update unpinned threads: repin, then ask Claude about the rest', () => UPDATE.run());
  map('<Space>w', 'Leader', 'pick a worktree', () => pickWorktree());
  map('<Space>cw', 'Leader', 'compare: worktree', () => compare('worktree'));
  map('<Space>ch', 'Leader', 'compare: HEAD', () => compare('head'));
  map('<Space>cs', 'Leader', 'compare: since Claude', () => compare('since'));
  map('<Space>cc', 'Leader', 'compare: pick commits (j/k, Enter, Shift-Enter for a range)', () => compare('commits'));

  // Help
  map('?', 'Help', 'this help', () => toggleHelp());
}

function scrollDiff(dy) {
  paneView($('#center')).el.scrollBy({ top: dy });
}

// Focus the worktree <select> and open its native picker. It gives focus
// back once a worktree is picked (app.js); a key on it while closed is a
// normal key again (dispatch.onKey).
function pickWorktree() {
  const s = $('#wt');
  s.focus();
  try { s.showPicker(); } catch { /* older browser */ }
}
