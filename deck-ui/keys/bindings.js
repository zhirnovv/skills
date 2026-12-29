// Every key binding. The help (?) and the which-key popup are generated
// from this table, so a binding's description is its documentation.

import { openArtifacts, goHome } from '../artifacts.js';
import { $, paneView, LINE_H as ROW_H } from '../dom.js';
import { S, emit } from '../state.js';
import { pinOf, repinLines, repinPick, whyNotPick, whyNoRepin, whyNotRepin } from '../model.js';
import { toast } from '../toast.js';
import { setViewFilter, foldTree, undoViewed } from '../files.js';
import { otherFilter } from '../viewfilter.js';
import { refresh } from '../data.js';
import { REPIN, threadOp, repinToPick } from '../actions.js';
import { setStyle, newerCommit, olderCommit, goNextUnread, goPrevUnread, pickBase } from '../controls.js';
import { toggleMax, togglePane } from '../layout.js';
import { L } from './state.js';
import { map, ANYWHERE } from './dispatch.js';
import { branchPart, branchFold, branchEnter } from './branch.js';
import { structureMove, structureFold } from '../structure.js';
import { stepTab } from '../fileview.js';
import { toggleHelp } from './hud.js';
import {
  diffMove, stepFile, seek, isHunk, isChange, isFolder, repaint, foldFile, foldFolder, foldAll,
  viewedAtCursor, folderViewedAtCursor, comment, enterVisual, swapVisual, yank, visualRange, exitVisual, expandAtCursor,
} from './cursor.js';
import {
  down, halfPage, edge, enter, escape, nextThread, withThread, toggleView,
  cycleFilter, winStep, treeRight, treeLeft, findFile, compare,
} from './lists.js';

let done = false;

export function defineBindings() {
  if (done) return;
  done = true;

  // Move
  map(['j', '<Down>'], 'Move', 'down', (n) => down(n), { modes: 'nv', at: ANYWHERE, id: 'move.down', tip: 'Down' });
  map(['k', '<Up>'], 'Move', 'up', (n) => down(-n), { modes: 'nv', at: ANYWHERE, id: 'move.up', tip: 'Up' });
  map('<C-d>', 'Move', 'half a page down', (n) => halfPage(1, n), { modes: 'nv', at: ANYWHERE });
  map('<C-u>', 'Move', 'half a page up', (n) => halfPage(-1, n), { modes: 'nv', at: ANYWHERE });
  map('<C-e>', 'Move', 'scroll down (cursor stays)', (n) => scrollDiff(3 * ROW_H * n), { modes: 'nv', win: ['diff'] });
  map('<C-y>', 'Move', 'scroll up (cursor stays)', (n) => scrollDiff(-3 * ROW_H * n), { modes: 'nv', win: ['diff'] });
  // A count means a line of the file in the diff, a row in the lists.
  map('gg', 'Move', 'first row; {n}gg: line n of this file', (n, had) => edge(false, n, had), { modes: 'nv', win: ['diff'], at: ANYWHERE });
  map('G', 'Move', 'last row; {n}G: line n of this file', (n, had) => edge(true, n, had), { modes: 'nv', win: ['diff'], at: ANYWHERE });
  map('gg', 'Move', 'first row; {n}gg: row n of the list', (n, had) => edge(false, n, had), { win: ['tree', 'threads'] });
  map('G', 'Move', 'last row; {n}G: row n of the list', (n, had) => edge(true, n, had), { win: ['tree', 'threads'] });
  map('}', 'Move', 'next hunk', (n) => diffMove(seek(isHunk, 1, n)), { modes: 'nv', win: ['diff'] });
  map('{', 'Move', 'previous hunk', (n) => diffMove(seek(isHunk, -1, n)), { modes: 'nv', win: ['diff'] });
  map(']c', 'Move', 'next change', (n) => diffMove(seek(isChange, 1, n)), { modes: 'nv', win: ['diff'] });
  map('[c', 'Move', 'previous change', (n) => diffMove(seek(isChange, -1, n)), { modes: 'nv', win: ['diff'] });
  map([']f', ']]'], 'Move', 'next file', (n) => stepFile(1, n), { win: ['diff'], at: ['code', 'tab'], id: 'file.next', tip: 'Next file', essential: 4 });
  map(['[f', '[['], 'Move', 'previous file', (n) => stepFile(-1, n), { win: ['diff'], at: ['code', 'tab'], id: 'file.prev', tip: 'Previous file' });
  map(']d', 'Move', 'next folder', (n) => diffMove(seek(isFolder, 1, n), 'top'), { win: ['diff'] });
  map('[d', 'Move', 'previous folder', (n) => diffMove(seek(isFolder, -1, n), 'top'), { win: ['diff'] });
  map('zz', 'Move', 'scroll: cursor to center', () => repaint('center'), { modes: 'nv', win: ['diff'] });
  map('zt', 'Move', 'scroll: cursor to top', () => repaint('top'), { modes: 'nv', win: ['diff'] });
  map('zb', 'Move', 'scroll: cursor to bottom', () => repaint('bottom'), { modes: 'nv', win: ['diff'] });

  // Getting around: the levels, and the way you came
  map('h', 'Getting around', 'back to the page you came from, else up a level (lists: fold first)', () => emit('back'), { win: ['diff'], at: ['code', 'tab'], id: 'go.back', tip: 'Back to where you came from', essential: 13 });
  map('l', 'Getting around', 'forward again (lists: unfold or open) · Outline: go to the line', () => (document.activeElement?.matches('.fv-symbol') ? document.activeElement.click() : history.forward()), { win: ['diff'], at: ['code', 'tab'], id: 'go.forward', tip: 'Forward again' });
  map('-', 'Getting around', 'up a level: code, files, commits', () => { if (!S.commits) emit('up', S.structure ? 'commits' : 'structure'); }, { at: ANYWHERE, id: 'go.up', tip: 'Up a level' });
  map('~', 'Getting around', 'home: the top of the branch page', () => goHome(), { modes: 'nv', at: ANYWHERE, id: 'go.home', tip: 'Home', essential: 15 });
  map('gt', 'Getting around', 'next tab of the file: Diff, Outline, Source', (n) => stepTab(n), { win: ['tree', 'diff'], at: ['code', 'tab'], id: 'file.tab', tip: 'Next tab', essential: 14 });
  map('gT', 'Getting around', 'previous tab of the file', (n) => stepTab(-n), { win: ['tree', 'diff'], at: ['code', 'tab'], id: 'file.tabPrev', tip: 'Previous tab' });
  map(['<CR>', '<Space>'], 'Getting around', 'branch page: open the item · Outline: go to the line', () => (S.commits ? branchEnter() : document.activeElement?.matches('.fv-symbol') && document.activeElement.click()), { at: ['commits', 'tab'] });
  map(['l', '<Right>'], 'Getting around', 'branch page: unfold the item, else open it', () => branchFold('open'), { at: ['commits'] });
  map(['h', '<Left>'], 'Getting around', 'branch page: fold the item, else go to the one it is under, else back', () => branchFold('close'), { at: ['commits'] });
  map('za', 'Getting around', 'branch page, files: fold / unfold', () => (S.commits ? branchFold('toggle') : structureFold()), { at: ['commits', 'structure'] });
  map('}', 'Getting around', 'branch page: next part (attention, added, timeline) · files: next folder', (n) => (S.commits ? branchPart(1, n) : nextFolder(1, n)), { at: ['commits', 'structure'] });
  map('{', 'Getting around', 'branch page: previous part · files: previous folder', (n) => (S.commits ? branchPart(-1, n) : nextFolder(-1, n)), { at: ['commits', 'structure'] });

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
  map('zv', 'Files', 'files: Inbox (new, changed since viewed, open threads) / All', () => viewFilterKey(otherFilter(S.viewFilter)), { at: ['code', 'tab'], id: 'files.inboxAll', tip: 'Files: Inbox / All', essential: 8 });
  map('x', 'Files', 'toggle viewed (partly viewed: marks it all; a folder row: all its files); a marked file leaves the inbox and the cursor goes on to the next', () => viewedAtCursor(), { win: ['diff', 'tree'], id: 'viewed.toggle', tip: 'Mark viewed / not viewed', essential: 6 });
  map('X', 'Files', 'toggle viewed for the whole folder', () => folderViewedAtCursor(), { win: ['diff', 'tree'], id: 'viewed.folder', tip: 'Mark the whole folder viewed / not viewed' });
  map('u', 'Files', 'undo the last viewed mark or unmark (again: the one before)', () => undoViewed(), { id: 'viewed.undo', tip: 'Undo the last viewed mark', essential: 7 });

  // Commits: review goes older to newer
  map('J', 'Commits', 'older commit (from the whole branch: the newest)', () => olderCommit(), { id: 'commit.older', tip: 'Older commit', essential: 1 });
  map('K', 'Commits', 'newer commit (the uncommitted changes last)', () => newerCommit(), { id: 'commit.newer', tip: 'Newer commit', essential: 2 });
  map(']u', 'Commits', 'next commit with something to read (older to newer, wrapping)', () => goNextUnread(), { id: 'commit.nextUnread', tip: 'Next commit to read', essential: 3 });
  map('[u', 'Commits', 'previous commit with something to read', () => goPrevUnread(), { id: 'commit.prevUnread', tip: 'Previous commit with something to read' });

  map('S', 'Commits', 'stamp the commit on screen: all of it read, or unread again (u undoes it)', () => emit('stamp'), { at: ['code', 'tab', 'structure'], id: 'commit.stamp', tip: 'Mark the whole commit read / unread' });

  // Comment
  map(['c', 'i'], 'Comment', 'comment on the line / selection (reopens a draft there) · files: on the file', () => comment(), { modes: 'nv', id: 'comment', tip: 'Comment on the line / selection', essential: 9 });
  map(['V', 'v'], 'Comment', 'visual line selection (again: leave it)', () => enterVisual(), { modes: 'nv', win: ['diff'] });
  map('o', 'Comment', 'jump to the other end of the selection', () => swapVisual(), { modes: 'v', win: ['diff'] });
  map('yy', 'Comment', "yank path:line · files: the path · threads: the thread's path:range and id", () => yank());
  map('y', 'Comment', 'yank path:range', () => yank(), { modes: 'v' });
  map('<Esc>', 'Comment', 'leave visual / close menu / discard draft (twice if it has text) / let go of the thread the keys act on / else back where you came from, or up a level: code, files, commits', () => escape(), { modes: 'nv', at: ['code', 'tab'] });

  // Threads
  map('<CR>', 'Threads', "diff: open/close the thread on this line, or fold a header (a large file: load it) · tree: show the file or the folder · list: go to the thread's code", () => enter());
  map(['n', ']t'], 'Threads', 'next thread', (n) => nextThread(1, n), { win: ['diff', 'threads'], id: 'thread.next', tip: 'Next thread', essential: 11 });
  map(['N', '[t'], 'Threads', 'previous thread', (n) => nextThread(-1, n), { win: ['diff', 'threads'], id: 'thread.prev', tip: 'Previous thread' });
  map('ss', 'Windows', 'switch between the list of files and the code', () => emit('structure-toggle'), { at: ANYWHERE, id: 'structure.toggle', tip: 'Files / code' });
  map('p', 'Threads', "repin the thread to where its code is now (or to the comment draft's lines)", () => withThread((t) => {
    if (whyNotRepin(t)) return toast(whyNotRepin(t));
    // Lines picked in the diff win (an unpinned thread's card offers them too).
    const pick = pinOf(t) !== 'pinned' && repinPick(S, t);
    if (pick) return repinToPick(t.id, pick);
    const lines = repinLines(t);
    if (!lines) return toast(whyNoRepin(t));
    const at = (t.anchor && t.anchor.state) || t.pin.anchorState || 'current';
    if (pinOf(t) === 'pinned' && !t.pin.repinTo && at === 'current') return toast(`${t.id} is already pinned to its code.`);
    threadOp(t.id, 'repin', { lines, path: t.pin.path }, `${t.id} repinned`);
  }), { id: 'thread.repin', tip: 'Repin to where its code is now' });
  map('p', 'Threads', 'repin the open thread to the selected lines', () => {
    const t = S.openThread && S.byId.get(S.openThread);
    if (!t) return toast('Open the thread first (Enter on it), then select the lines to pin it to.');
    const r = visualRange();
    const why = whyNotPick(S, t, r) || whyNotRepin(t);
    if (why) return toast(why);
    const pick = repinPick(S, t, r);
    exitVisual();
    repinToPick(t.id, pick);
  }, { modes: 'v', win: ['diff'], id: 'thread.repinSelection', tip: 'Repin to the selected lines' });
  map('w', 'Threads', 'toggle as written / now', () => toggleView(), { id: 'thread.writtenNow', tip: 'Code: as written / now' });
  map('f', 'Threads', 'next thread filter', () => cycleFilter(1), { id: 'threads.filterNext', tip: 'Next thread filter' });
  map('F', 'Threads', 'previous thread filter', () => cycleFilter(-1), { id: 'threads.filterPrev', tip: 'Previous thread filter' });

  // Windows
  map('<C-h>', 'Windows', 'window left (files ← diff ← threads)', () => winStep(-1), { modes: 'nv', at: ANYWHERE });
  map('<C-l>', 'Windows', 'window right', () => winStep(1), { modes: 'nv', at: ANYWHERE });
  map(['l', 'o'], 'Windows', 'files: open folder / file · threads: open the thread / jump to its code', () => (L.win === 'tree' ? treeRight() : enter()), { win: ['tree', 'threads'] });
  map('h', 'Windows', 'files: go to its folder / close it / back to the page you came from', () => treeLeft(), { win: ['tree'] });
  map('/', 'Windows', 'filter files (Enter: done, Esc: leave)', () => findFile(), { id: 'files.filter', tip: 'Filter files' });
  // Handled by a capture listener (index.js), so it works in text boxes too.
  map('<S-Esc>', 'Windows', 'maximize the focused zone / restore (works in text boxes too)', () => toggleMax(), { displayOnly: true, id: 'layout.maximize', tip: 'Maximize the focused zone / restore' });

  // Show: panes, places and how the code is compared
  map('e', 'Show', 'show / hide the file tree (the keys stay in their window, unless it is the one hidden)', () => togglePane('tree'), { at: ['code', 'tab'], id: 'pane.files', tip: 'Show / hide files' });
  map('t', 'Show', 'show / hide the thread list (the keys stay in their window, unless it is the one hidden)', () => togglePane('threads'), { at: ANYWHERE, id: 'pane.threads', tip: 'Show / hide threads' });
  map('D', 'Show', 'unified / split diff', () => setStyle(S.diffStyle === 'split' ? 'unified' : 'split'), { at: ANYWHERE, id: 'diff.style', tip: 'Unified / split diff' });
  map('R', 'Show', 'refresh', () => refresh(), { at: ANYWHERE, id: 'refresh', tip: 'Refresh' });
  map('P', 'Show', 'repin threads whose commit was rewritten but whose code is (nearly) unchanged (Repin N)', () => REPIN.run(), { at: ANYWHERE, id: 'threads.repinAuto', tip: 'Repin threads whose commit was rewritten (amend, rebase) but whose code is unchanged or nearly (≥80% similar)' });
  map('A', 'Show', 'artifacts: this worktree\'s pages (again: back to the code)', () => openArtifacts(), { at: ANYWHERE, id: 'artifacts.open', tip: 'Artifacts' });
  map('b', 'Show', 'pick a worktree', () => pickWorktree(), { at: ANYWHERE, id: 'worktree.pick', tip: 'Pick a worktree' });
  map('W', 'Show', 'compare: worktree', () => compare('worktree'), { at: ANYWHERE, id: 'compare.worktree', tip: 'Whole branch: merge-base to the working tree, untracked files included' });
  map('H', 'Show', 'compare: HEAD', () => compare('head'), { at: ANYWHERE, id: 'compare.head', tip: 'Whole branch: merge-base to HEAD' });
  map('B', 'Show', 'change the diff base (Enter: apply, empty: the default, Esc: leave)', () => pickBase(), { at: ANYWHERE, id: 'base.pick', tip: 'The branch this view diffs against: pick one, or empty the box for the default' });
  map('C', 'Show', 'go to the commit graph (j/k, Enter: a commit, Shift-Enter: a range, x: mark it read, Esc: back)', () => compare('commits'), { at: ANYWHERE, id: 'commit.graph', tip: 'Go to the commit graph' });

  // The commit graph (graph.js and branch.js handle these keys).
  map('<CR>', 'Commit graph', 'view this commit', null, { displayOnly: true, id: 'graph.pick', tip: 'View this commit' });
  map('<S-CR>', 'Commit graph', 'view the range from the selected commit to this one', null, { displayOnly: true, id: 'graph.range', tip: 'View the range to this commit' });
  map('x', 'Commit graph', 'mark the commit read / unread', null, { displayOnly: true, id: 'graph.read', tip: 'Mark the commit read / unread' });

  // In a text box (the browser's own keys; listed for the buttons' tooltips).
  map('<C-CR>', 'Text box', 'send the comment (⌘-Enter too)', null, { displayOnly: true, id: 'draft.send', tip: 'Send' });
  map('<Esc>', 'Text box', 'leave the text box (the draft stays)', null, { displayOnly: true });

  // Help
  map('?', 'Help', 'this help', () => toggleHelp(), { id: 'help', tip: 'Keyboard shortcuts', essential: 12 });
}

function nextFolder(dir, n) {
  structureMove((rows, i) => {
    for (; n > 0; n--) {
      let j = i + dir;
      while (rows[j] && !rows[j].node.dir) j += dir;
      if (!rows[j]) break;
      i = j;
    }
    return i;
  });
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
