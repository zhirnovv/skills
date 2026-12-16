// Every key binding. The help (?) and the which-key popup are generated
// from this table, so a binding's description is its documentation.

import { $, paneView, LINE_H as ROW_H } from '../dom.js';
import { S } from '../state.js';
import { pinOf, repinLines, repinPick, whyNotPick, whyNoRepin } from '../model.js';
import { toast } from '../toast.js';
import { setViewFilter, foldTree, undoViewed } from '../files.js';
import { otherFilter } from '../viewfilter.js';
import { refresh } from '../data.js';
import { SEND, REPIN, reopenThread, resolveThread, threadOp, repinToPick, threadAction } from '../actions.js';
import { setStyle, newerCommit, olderCommit, goNextUnread, goPrevUnread, pickBase } from '../controls.js';
import { toggleMax, togglePane } from '../layout.js';
import { L } from './state.js';
import { map } from './dispatch.js';
import { toggleHelp } from './hud.js';
import {
  diffMove, seek, isHunk, isChange, isFile, isFolder, repaint, foldFile, foldFolder, foldAll,
  viewedAtCursor, folderViewedAtCursor, comment, enterVisual, swapVisual, yank, visualRange, exitVisual, expandAtCursor,
} from './cursor.js';
import {
  down, halfPage, edge, enter, escape, nextThread, withThread, reply, resolve, toggleView,
  cycleFilter, winStep, treeRight, treeLeft, findFile, compare,
} from './lists.js';

let done = false;

export function defineBindings() {
  if (done) return;
  done = true;

  // Move
  map(['j', '<Down>'], 'Move', 'down', (n) => down(n), { modes: 'nv', id: 'move.down', tip: 'Down' });
  map(['k', '<Up>'], 'Move', 'up', (n) => down(-n), { modes: 'nv', id: 'move.up', tip: 'Up' });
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
  map([']f', ']]'], 'Move', 'next file', (n) => diffMove(seek(isFile, 1, n), 'top'), { win: ['diff'], id: 'file.next', tip: 'Next file', essential: 4 });
  map(['[f', '[['], 'Move', 'previous file', (n) => diffMove(seek(isFile, -1, n), 'top'), { win: ['diff'], id: 'file.prev', tip: 'Previous file' });
  map(']d', 'Move', 'next folder', (n) => diffMove(seek(isFolder, 1, n), 'top'), { win: ['diff'] });
  map('[d', 'Move', 'previous folder', (n) => diffMove(seek(isFolder, -1, n), 'top'), { win: ['diff'] });
  map('zz', 'Move', 'scroll: cursor to center', () => repaint('center'), { modes: 'nv', win: ['diff'] });
  map('zt', 'Move', 'scroll: cursor to top', () => repaint('top'), { modes: 'nv', win: ['diff'] });
  map('zb', 'Move', 'scroll: cursor to bottom', () => repaint('bottom'), { modes: 'nv', win: ['diff'] });

  // Files & folds
  map('za', 'Files', 'toggle the file (on a folder row: the folder; a large file: load its diff)', () => foldFile('toggle'), { win: ['diff'], id: 'file.toggle', tip: 'Open / close the file', essential: 5 });
  map('zo', 'Files', 'open the file (a large file: load its diff)', () => foldFile('open'), { win: ['diff'] });
  map('zc', 'Files', 'close the file', () => foldFile('close'), { win: ['diff'] });
  map('zA', 'Files', 'toggle the folder', () => foldFolder('toggle'), { win: ['diff'], id: 'folder.toggle', tip: 'Open / close the folder' });
  map('zO', 'Files', 'open the folder', () => foldFolder('open'), { win: ['diff'] });
  map('zC', 'Files', 'close the folder', () => foldFolder('close'), { win: ['diff'] });
  map('ze', 'Files', "show the unchanged lines hidden next to the cursor's block (a file header: all of them)", () => expandAtCursor(false), { modes: 'nv', win: ['diff'] });
  map('zE', 'Files', "show all of the file's hidden lines", () => expandAtCursor(true), { modes: 'nv', win: ['diff'] });
  map('zM', 'Files', 'diff: close everything (the file list folds too)', () => foldAll(true), { win: ['diff', 'threads'], id: 'diff.closeAll', tip: 'Close every file' });
  map('zR', 'Files', 'diff: open everything (viewed files stay shut; hidden ones stay hidden)', () => foldAll(false), { win: ['diff', 'threads'], id: 'diff.openAll', tip: 'Open every file' });
  map('zM', 'Files', 'file list: collapse every folder (the diff stays as it is)', () => foldTree(true), { win: ['tree'], id: 'tree.collapseAll', tip: 'Collapse all folders in the file list' });
  map('zR', 'Files', 'file list: expand every folder (hidden files stay hidden)', () => foldTree(false), { win: ['tree'], id: 'tree.expandAll', tip: 'Expand all folders in the file list' });
  map('zv', 'Files', 'files: Inbox (new, changed since viewed, open threads) / All', () => viewFilterKey(otherFilter(S.viewFilter)), { id: 'files.inboxAll', tip: 'Files: Inbox / All', essential: 8 });
  map('x', 'Files', 'toggle viewed (partly viewed: marks it all; a folder row: all its files); a marked file leaves the inbox and the cursor goes on to the next', () => viewedAtCursor(), { win: ['diff', 'tree'], id: 'viewed.toggle', tip: 'Mark viewed / not viewed', essential: 6 });
  map('X', 'Files', 'toggle viewed for the whole folder', () => folderViewedAtCursor(), { win: ['diff', 'tree'], id: 'viewed.folder', tip: 'Mark the whole folder viewed / not viewed' });
  map('u', 'Files', 'undo the last viewed mark or unmark (again: the one before)', () => undoViewed(), { id: 'viewed.undo', tip: 'Undo the last viewed mark', essential: 7 });

  // Commits: review goes older to newer
  map(['J', '<Space>cp'], 'Commits', 'older commit (from the whole branch: the newest)', () => olderCommit(), { id: 'commit.older', tip: 'Older commit', essential: 1 });
  map(['K', '<Space>cn'], 'Commits', 'newer commit (the uncommitted changes last)', () => newerCommit(), { id: 'commit.newer', tip: 'Newer commit', essential: 2 });
  map([']u', '<Space>cu'], 'Commits', 'next commit with something to read (older to newer, wrapping)', () => goNextUnread(), { id: 'commit.nextUnread', tip: 'Next commit to read', essential: 3 });
  map('[u', 'Commits', 'previous commit with something to read', () => goPrevUnread(), { id: 'commit.prevUnread', tip: 'Previous commit with something to read' });

  // Comment
  map(['c', 'i'], 'Comment', 'comment on the line / selection (reopens a draft there) · files: on the file · threads: reply', () => comment(), { modes: 'nv', id: 'comment', tip: 'Comment on the line / selection', essential: 9 });
  map(['V', 'v'], 'Comment', 'visual line selection (again: leave it)', () => enterVisual(), { modes: 'nv', win: ['diff'] });
  map('o', 'Comment', 'jump to the other end of the selection', () => swapVisual(), { modes: 'v', win: ['diff'] });
  map('yy', 'Comment', "yank path:line · files: the path · threads: the thread's path:range and id", () => yank());
  map('y', 'Comment', 'yank path:range', () => yank(), { modes: 'v' });
  map('<Esc>', 'Comment', 'leave visual / close menu / discard draft (twice if it has text) / let go of the thread the keys act on', () => escape(), { modes: 'nv' });

  // Threads
  map('<CR>', 'Threads', "diff: open/close the thread on this line, or fold a header (a large file: load it) · tree: open · list: go to the thread's code", () => enter());
  map(['n', ']t'], 'Threads', 'next thread', (n) => nextThread(1, n), { win: ['diff', 'threads'], id: 'thread.next', tip: 'Next thread', essential: 11 });
  map(['N', '[t'], 'Threads', 'previous thread', (n) => nextThread(-1, n), { win: ['diff', 'threads'], id: 'thread.prev', tip: 'Previous thread' });
  map('r', 'Threads', 'reply', () => withThread((t, c) => reply(t, c)), { id: 'thread.reply', tip: 'Reply to the thread', essential: 10 });
  map('sf', 'Threads', 'resolve: fixed', () => resolve('code-change'), { id: 'thread.resolveFixed', tip: 'Resolve: fixed' });
  map('sa', 'Threads', 'resolve: answered', () => resolve('answered'), { id: 'thread.resolveAnswered', tip: 'Resolve: answered' });
  map('sw', 'Threads', "resolve: won't fix", () => resolve('wontfix'), { id: 'thread.resolveWontfix', tip: "Resolve: won't fix" });
  map('sm', 'Threads', 'resolve: no reason', () => resolve('manual'), { id: 'thread.resolveManual', tip: 'Resolve: no reason' });
  map('so', 'Threads', 'reopen', () => withThread((t) => (t.status === 'open' ? toast(`${t.id} is already open.`) : reopenThread(t.id))), { id: 'thread.reopen', tip: 'Reopen the thread' });
  map('p', 'Threads', "repin the thread to where its code is now (or to the comment draft's lines)", () => withThread((t) => threadAction(t, 'repin', () => {
    // Lines picked in the diff win (an unpinned thread's card offers them too).
    const pick = pinOf(t) !== 'pinned' && repinPick(S, t);
    if (pick) return repinToPick(t.id, pick);
    const lines = repinLines(t);
    if (!lines) return toast(whyNoRepin(t));
    const at = (t.anchor && t.anchor.state) || t.pin.anchorState || 'current';
    if (pinOf(t) === 'pinned' && !t.pin.repinTo && at === 'current') return toast(`${t.id} is already pinned to its code.`);
    threadOp(t.id, 'repin', { lines, path: t.pin.path }, `${t.id} repinned`);
  })), { id: 'thread.repin', tip: 'Repin to where its code is now' });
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
  }, { modes: 'v', win: ['diff'], id: 'thread.repinSelection', tip: 'Repin to the selected lines' });
  map('dd', 'Threads', 'clear an unpinned thread: resolve as discarded', () => withThread((t) => threadAction(t, 'discard', () => resolveThread(t.id, 'discarded'))), { id: 'thread.discard', tip: 'Clear: resolve as discarded' });
  map('S', 'Threads', 'send to Claude (for /v:review)', () => withThread((t) => threadAction(t, 'send', () => threadOp(t.id, 'sent', {}, `Sent ${t.id} to Claude`))), { id: 'thread.send', tip: 'Send to Claude' });
  map('w', 'Threads', 'toggle as written / now', () => toggleView(), { id: 'thread.writtenNow', tip: 'Code: as written / now' });
  map('f', 'Threads', 'next thread filter', () => cycleFilter(1), { id: 'threads.filterNext', tip: 'Next thread filter' });
  map('F', 'Threads', 'previous thread filter', () => cycleFilter(-1), { id: 'threads.filterPrev', tip: 'Previous thread filter' });

  // Windows
  map('<C-h>', 'Windows', 'window left (files ← diff ← threads)', () => winStep(-1), { modes: 'nv' });
  map('<C-l>', 'Windows', 'window right', () => winStep(1), { modes: 'nv' });
  map(['l', 'o'], 'Windows', 'files: open folder / file · threads: open the thread / jump to its code', () => (L.win === 'tree' ? treeRight() : enter()), { win: ['tree', 'threads'] });
  map('h', 'Windows', 'files: close folder / go to its folder', () => treeLeft(), { win: ['tree'] });
  map(['/', '<Space>f'], 'Windows', 'filter files (Enter: done, Esc: leave)', () => findFile(), { id: 'files.filter', tip: 'Filter files' });
  // Handled by a capture listener (index.js), so it works in text boxes too.
  map('<S-Esc>', 'Windows', 'maximize the focused zone / restore (works in text boxes too)', () => toggleMax(), { displayOnly: true, id: 'layout.maximize', tip: 'Maximize the focused zone / restore' });

  // Leader
  map('<Space>e', 'Leader', 'show / hide the file tree (the keys stay in their window, unless it is the one hidden)', () => togglePane('tree'), { id: 'pane.files', tip: 'Show / hide files and diff controls' });
  map('<Space>t', 'Leader', 'show / hide the thread list (the keys stay in their window, unless it is the one hidden)', () => togglePane('threads'), { id: 'pane.threads', tip: 'Show / hide threads' });
  map('<Space>d', 'Leader', 'unified / split diff', () => setStyle(S.diffStyle === 'split' ? 'unified' : 'split'), { id: 'diff.style', tip: 'Unified / split diff' });
  map('<Space>r', 'Leader', 'refresh', () => refresh(), { id: 'refresh', tip: 'Refresh' });
  map('<Space>s', 'Leader', 'send open threads waiting on Claude (skips your turn)', () => SEND.run(), { id: 'threads.sendOpen', tip: 'Send open threads waiting on Claude so /v:review handles them first (your-turn threads are skipped)' });
  map('<Space>u', 'Leader', 'repin threads whose commit was rewritten but whose code is (nearly) unchanged (Repin N)', () => REPIN.run(), { id: 'threads.repinAuto', tip: 'Repin threads whose commit was rewritten (amend, rebase) but whose code is unchanged or nearly (≥80% similar)' });
  map('<Space>w', 'Leader', 'pick a worktree', () => pickWorktree(), { id: 'worktree.pick', tip: 'Pick a worktree' });
  map('<Space>cw', 'Leader', 'compare: worktree', () => compare('worktree'), { id: 'compare.worktree', tip: 'Whole branch: merge-base to the working tree, untracked files included' });
  map('<Space>ch', 'Leader', 'compare: HEAD', () => compare('head'), { id: 'compare.head', tip: 'Whole branch: merge-base to HEAD' });
  map('<Space>cb', 'Leader', 'change the diff base (Enter: apply, empty: the default, Esc: leave)', () => pickBase(), { id: 'base.pick', tip: 'The branch this view diffs against: pick one, or empty the box for the default' });
  map('<Space>cc', 'Leader', 'go to the commit graph (j/k, Enter: a commit, Shift-Enter: a range, x: mark it read, Esc: back)', () => compare('commits'), { id: 'commit.graph', tip: 'Go to the commit graph' });

  // The commit graph (graph.js and dispatch.menuKeys handle these keys).
  map('<CR>', 'Commit graph', 'view this commit', null, { displayOnly: true, id: 'graph.pick', tip: 'View this commit' });
  map('<S-CR>', 'Commit graph', 'view the range from the selected commit to this one', null, { displayOnly: true, id: 'graph.range', tip: 'View the range to this commit' });
  map('x', 'Commit graph', 'mark the commit read / unread', null, { displayOnly: true, id: 'graph.read', tip: 'Mark the commit read / unread' });

  // In a text box (the browser's own keys; listed for the buttons' tooltips).
  map('<C-CR>', 'Text box', 'send the comment or reply (⌘-Enter too)', null, { displayOnly: true, id: 'draft.send', tip: 'Send' });
  map('<Esc>', 'Text box', 'leave the text box (the draft stays)', null, { displayOnly: true });

  // Help
  map('?', 'Help', 'this help', () => toggleHelp(), { id: 'help', tip: 'Keyboard shortcuts', essential: 12 });
}

// zv: set the view filter and say what it hides.
function viewFilterKey(v) {
  setViewFilter(v);
  const n = S.hiddenCount;
  const msg = v === 'all' ? 'Showing all files'
    : S.inboxClear ? 'Inbox: clear, every file shows' : `Inbox: ${n} viewed file${n === 1 ? '' : 's'} hidden`;
  toast(msg, '', null, { key: 'view-filter' });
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
