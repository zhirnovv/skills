// node --test pi/tests/vim.test.mjs — use the installed Pi, not a mock editor.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
const agent = `${root}/@earendil-works/pi-coding-agent`;
const parentURL = pathToFileURL(`${agent}/package.json`).href;
registerHooks({ resolve(id, context, next) {
  if (id.startsWith('@earendil-works/')) return next(id, { ...context, parentURL });
  return next(id, context);
} });
const { default: vim } = await import('../extensions/vim.ts');
const { Container, ScrollView, SelectList, SettingsList, stripTerminalSequences, visibleWidth } = await import('@earendil-works/pi-tui');
const { KeybindingsManager } = await import(`${agent}/dist/core/keybindings.js`);
const esc = '\x1b', send = '\x1b[13;5u';
function setup(entries = []) {
  const state = { level: 'medium', sent: [], actions: [], idle: true, navigated: [], forks: [] };
  let messages;
  const document = new Container(), chat = new Container();
  document.addChild({ render: () => ['Pi header'] });
  document.addChild(new Container());
  document.addChild(chat);
  const byId = new Map(entries.map(e => [e.id, e]));
  for (let e = entries.at(-1); e; e = byId.get(e.parentId)) {
    const text = e.message.content?.[0].text ?? 'tool result';
    chat.children.unshift({ messageId: e.id, render: () => text.split('\n') });
  }
  const view = new ScrollView(document, { primary: true, follow: 'end', scrollbar: 'never' });
  const tui = { requestRender() {}, terminal: { rows: 40, columns: 100 }, getPrimaryScrollView: () => view,
    getFocusedComponent: () => state.focus ?? state.editor };
  state.terminal = tui.terminal;
  state.view = view;
  state.chat = chat;
  state.render = () => {
    const rows = document.render(70);
    view.updateLayout(rows.length, 5, () => {});
    return rows.join('\n');
  };
  state.selected = () => stripTerminalSequences(state.render()).split(/▶ [^\n]+\n/)[1]?.split('\n').find(line => !line.includes('· preview'))?.trimEnd();
  state.render();
  const ui = {
    getEditorText: () => state.editor.getText(),
    onTerminalInput(handler) { state.input = handler; return () => { state.input = undefined; }; },
    notify: message => state.notice = message,
    theme: { fg: (_, s) => s, getBgAnsi: color => { assert.equal(color, 'searchMatchBg'); return '\x1b[43m'; }, bg: (color, text) => { assert.equal(color, 'selectedBg'); return `\x1b[44m${text}\x1b[49m`; } },
    setFooter(factory) {
      state.theme = ui.theme;
      state.footer = factory(tui, ui.theme, { onBranchChange: () => () => {}, getGitBranch: () => 'feature' });
    },
    setStatus(_, label) { state.status = label; },
    setEditorComponent(factory) {
      state.editor = factory(tui, { borderColor: s => s }, new KeybindingsManager());
    },
  };
  const ctx = { mode: 'tui', ui, cwd: `${process.env.HOME}/项目`, model: { id: 'test-model', reasoning: true },
    getContextUsage: () => ({ percent: 42, contextWindow: 200000 }), isIdle: () => state.idle, hasPendingMessages: () => false,
    sessionManager: { getEntries: () => entries, getLeafId: () => entries.at(-1)?.id },
    fork: (id, options) => state.forks.push([id, options]),
    navigateTree: (id, options) => state.navigated.push([id, options]) };
  vim({ registerCommand(name, command) { if (name === 'vim-messages') messages = command.handler; },
    on(event, start) { if (event === 'session_start') start({}, ctx); },
    getThinkingLevel: () => state.level, setThinkingLevel: l => state.level = l });
  const e = state.editor;
  state.copied = [];
  e.copy = text => state.copied.push(text);
  e.onSubmit = text => {
    if (text.split(' ')[0] === '/vim-messages') state.finished = messages(text.slice('/vim-messages'.length).trim(), ctx);
    else state.sent.push(text);
  };
  for (const action of ['select', 'cycleForward', 'cycleBackward']) e.onAction(`app.model.${action}`, () => state.actions.push(action));
  for (const action of ['tree', 'fork', 'new', 'resume']) e.onAction(`app.session.${action}`, () => state.actions.push(action));
  state.keys = keys => {
    for (const c of keys) {
      const result = state.input(c);
      if (!result?.consume) (state.focus ?? e).handleInput(result?.data ?? c);
    }
  };
  return state;
}

const msg = (id, parentId, role, text) => ({ id, parentId, type: 'message', message: { role, content: [{ type: 'text', text }] } });
const tree = [msg('a', null, 'user', 'start'), msg('b', 'a', 'assistant', 'choose'),
  msg('c', 'b', 'user', 'alternative'), msg('d', 'c', 'assistant', 'other answer'),
  msg('e', 'b', 'user', 'current'), { id: 'f', parentId: 'e', type: 'message', message: { role: 'toolResult' } },
  msg('g', 'f', 'assistant', 'reply')];

test('NORMAL Ctrl+D scrolls until the bottom, then exits only with an empty prompt', () => {
  const s = setup([msg('a', null, 'assistant', 'line\n'.repeat(20))]);
  let exits = 0;
  s.editor.onCtrlD = () => exits++;
  const bottom = s.view.scrollTop;
  s.keys('\x15');
  assert.equal(s.view.scrollTop, bottom - 2);
  s.keys('\x04');
  assert.equal(s.view.scrollTop, bottom);
  assert.equal(exits, 0);
  s.keys('\x04');
  assert.equal(exits, 1);
  s.keys(`idraft${esc}\x04\x15`);
  assert.equal(exits, 1);
  assert.equal(s.view.scrollTop, bottom - 2);
  assert.equal(s.editor.getText(), 'draft');
  assert.equal(s.status, 'NORMAL');
});

test('selection shades only the message, across padding, native backgrounds and Markdown resets', () => {
  const s = setup(tree);
  const user = s.chat.children.find(c => c.messageId === 'e');
  const original = ['\x1b[44m🚀\x1b[0m bold', '', 'current'];
  user.render = () => original;
  const shaded = () => s.render().split('\n').filter(row => row.startsWith('\x1b[43m'));
  s.keys('K');
  assert.equal(shaded().length, 1);
  assert.equal(s.selected(), 'reply');
  s.keys('K');
  const rows = shaded();
  assert.deepEqual(rows.map(visibleWidth), [70, 70, 70]);
  assert.ok(rows[0].includes('\x1b[44m\x1b[43m🚀\x1b[0m\x1b[43m bold'));
  assert.ok(rows.every(row => row.endsWith('\x1b[49m')));
  assert.match(s.render(), /\ntool result\nreply$/);
  s.keys('[[');
  assert.equal(shaded().length, 1);
  assert.equal(s.selected(), 'alternative');
  s.keys(esc);
  assert.deepEqual(shaded(), []);
  assert.ok(s.render().includes(original.join('\n')));
});

test('K and J traverse messages from either end; J past the last returns to the draft', async () => {
  const s = setup(tree);
  const original = s.render();
  s.keys('K');
  assert.equal(s.selected(), 'reply');
  assert.match(s.render(), /choose\ncurrent\ntool result\n▶/);
  s.keys('K');
  assert.equal(s.selected(), 'current');
  s.keys('J');
  assert.equal(s.selected(), 'reply');
  s.keys('J');
  await s.finished;
  assert.equal(s.render(), original);
  s.keys('J');
  assert.equal(s.selected(), 'start');
  assert.equal(s.view.scrollTop, 0);
  s.keys('J');
  assert.equal(s.selected(), 'choose');
  s.keys(esc);
  assert.equal(s.render(), original);
  assert.equal(s.view.isFollowingEnd, true);
  await s.finished;
  assert.deepEqual(s.navigated, []);
});

test('one-line footer matches the prompt border and reserves effort colors for the model', () => {
  const s = setup();
  const color = code => text => `\x1b[${code}m${text}\x1b[39m`;
  s.theme.fg = (name, text) => color(({ accent: 36, success: 32, warning: 33, error: 31 })[name] ?? 37)(text);
  s.theme.getThinkingBorderColor = level => color(level === 'medium' ? 34 : 35);
  const line = width => {
    const rows = s.footer.render(width);
    assert.equal(rows.length, 1);
    assert.ok(visibleWidth(rows[0]) <= width);
    return rows[0];
  };
  assert.equal(stripTerminalSequences(line(80)).replace(/ +/g, ' '),
    'NORMAL ~/项目 (feature) ctx 42%/200k test-model · medium');
  assert.ok(line(80).includes('\x1b[34mtest-model · medium'));
  s.keys('ge');
  assert.ok(line(80).includes('\x1b[35mtest-model · high'));
  for (const [key, mode, color] of [['', 'NORMAL', 36], ['i', 'INSERT', 32], [esc + 'v', 'VISUAL', 33], [esc + '!', 'SHELL', 31]]) {
    s.keys(key);
    s.editor.borderColor = () => 'overwritten by Pi';
    assert.ok(s.editor.render(80)[0].includes(`\x1b[${color}m─`));
    assert.ok(line(80).startsWith(`\x1b[${color}m${mode}`));
  }
  for (let width = 1; width <= 70; width++) line(width);
  assert.match(stripTerminalSequences(line(48)), /ctx 42%\/200k  test-model · high$/);
});

test('status counts navigable messages on the previewed path without wrapping', () => {
  const s = setup([...tree, msg('h', 'g', 'user', 'next')]);
  s.keys('K');
  assert.match(s.status, /^MESSAGES 5\/5 /);
  s.keys('j');
  assert.match(s.status, /^MESSAGES 5\/5 /);
  s.terminal.columns = 18;
  s.keys('ggk');
  assert.equal(s.status, 'MESSAGES 1/5');
  s.keys('G[[');
  assert.equal(s.status, 'MESSAGES 3/4');
  s.terminal.columns = 8;
  s.keys('G');
  assert.equal(s.status, '4/4');
  s.keys(']]');
  assert.equal(s.status, '3/5');
  s.keys(esc);
  assert.equal(s.status, 'NORMAL');
});

test('selection and viewport move in the same layout even when preview height changes', () => {
  const s = setup([msg('a', null, 'user', 'start'), msg('b', 'a', 'user', 'long\n'.repeat(30)),
    msg('c', 'b', 'assistant', 'end'), msg('d', 'a', 'user', 'short')]);
  const layout = s.view.updateLayout;
  s.keys('K');
  assert.equal(s.selected(), 'short');
  s.keys('[[G');
  assert.equal(s.selected(), 'end');
  assert.ok(s.view.scrollTop >= 30, 'first frame should already show the new leaf');
  s.keys('gg');
  assert.equal(s.selected(), 'start');
  assert.equal(s.view.scrollTop, 0);
  s.keys(esc);
  assert.equal(s.view.updateLayout, layout);
});

test('live components without IDs stay in order and new output survives cancellation', async () => {
  const s = setup([msg('1', null, 'user', 'same'), msg('2', '1', 'assistant', 'answer'), msg('3', '2', 'user', 'same')]);
  s.chat.children = [
    { text: 'same', markdownTransformers: [], render: () => ['first'] },
    { lastMessage: { content: [{ type: 'text', text: 'answer' }] }, render: () => ['rendered answer'] },
    { text: 'same', markdownTransformers: [], render: () => ['second'] },
  ];
  s.keys('K');
  assert.equal(s.selected(), 'second');
  s.keys('K');
  assert.equal(s.selected(), 'rendered answer');
  s.keys('K');
  assert.equal(s.selected(), 'first');
  s.chat.addChild({ render: () => ['new output'] });
  s.keys(esc);
  await s.finished;
  assert.equal(s.render(), 'Pi header\nfirst\nrendered answer\nsecond\nnew output');
});

test('brackets preview alternatives directly, gJ joins draft lines', async () => {
  const s = setup(tree);
  s.keys('[');
  assert.equal(s.status, 'NORMAL  [_');
  s.keys(`${esc}]]`);
  assert.equal(s.selected(), 'alternative');
  assert.match(s.render(), /start\nchoose\n▶/);
  assert.doesNotMatch(s.render(), /current/);
  s.keys('[');
  assert.match(s.status, /\[_/);
  s.keys('[');
  assert.equal(s.selected(), 'current');
  s.keys(esc);
  await s.finished;
  s.keys(`ione\rtwo${esc}gggJ`);
  assert.equal(s.editor.getText(), 'one two');
  s.keys('[[');
  assert.equal(s.selected(), 'alternative');
  s.keys(esc);
  assert.equal(s.editor.getText(), 'one two');
});

test('browse branches without switching until Enter, then navigate by ID', async () => {
  const s = setup(tree);
  s.keys('gk');
  assert.equal(s.selected(), 'reply');
  s.keys('gg');
  assert.equal(s.selected(), 'start');
  s.keys('Gh');
  assert.equal(s.selected(), 'alternative');
  s.keys('j');
  assert.equal(s.selected(), 'other answer');
  assert.deepEqual(s.navigated, []);
  s.keys('\r');
  await s.finished;
  assert.deepEqual(s.navigated, [['d', { summarize: false }]]);
  s.keys('gk');
  s.keys('k\r');
  await s.finished;
  assert.equal(s.navigated[1][0], 'e');
});

test('native lists move and jump without rebinding q or Ctrl+b/f', () => {
  const s = setup();
  const items = Array.from({ length: 25 }, (_, i) => ({ value: `${i}`, label: `row ${i}` }));
  const list = s.focus = new SelectList(items, 6, {});
  let cancelled = false;
  list.onCancel = () => { cancelled = true; };
  for (const key of ['j', 'k']) assert.equal(s.input(key), undefined);
  s.keys('\x0e');
  assert.equal(list.getSelectedItem().value, '1');
  s.keys('g\x0e');
  assert.equal(list.getSelectedItem().value, '2');
  assert.equal(s.status, 'NORMAL');
  s.keys('\x10');
  assert.equal(list.getSelectedItem().value, '1');
  for (const key of ['q', '\x02', '\x06']) assert.equal(s.input(key), undefined);
  s.keys('G');
  assert.equal(list.getSelectedItem().value, '24');
  s.keys(`gg${esc}`);
  assert.equal(list.getSelectedItem().value, '0');
  assert.equal(cancelled, true);
});

test('model picker passes typing and Esc through while Ctrl-N/P move rows', () => {
  const s = setup(), typed = [];
  s.focus = { searchInput: {}, filteredModels: [1, 2], selectedIndex: 0, handleInput: key => typed.push(key) };
  s.keys(`g/jkG\x0e\x10${esc}`);
  assert.deepEqual(typed, ['g', '/', 'j', 'k', 'G', '\x1b[B', '\x1b[A', esc]);
});

test('settings filter immediately and Ctrl-N/P move within matches', () => {
  const s = setup();
  const items = ['one', 'jkl', 'jkl two'].map(label => ({ label, id: label, currentValue: 'yes' }));
  const list = s.focus = new SettingsList(items, 10, {}, () => {}, () => {}, { enableSearch: true });
  s.keys('jk\x0e');
  assert.equal(list.searchInput.getValue(), 'jk');
  assert.equal(list.selectedIndex, 1);
  s.keys('\x10');
  assert.equal(list.selectedIndex, 0);
  assert.equal(s.status, 'NORMAL');
  s.keys('l\x0e');
  assert.equal(list.searchInput.getValue(), 'jkl');
  assert.equal(list.selectedIndex, 1);
  s.focus = undefined;
  s.keys('ijkGq');
  assert.equal(s.editor.getText(), 'jkGq');
});

test('session picker passes j/k and other letters to search', () => {
  const s = setup(), typed = [];
  s.focus = { sessionList: { selectedIndex: 0, filteredSessions: [1, 2], searchInput: {} }, handleInput: key => typed.push(key) };
  s.keys('jkgg\x0e\x10');
  assert.deepEqual(typed, ['j', 'k', 'g', 'g', '\x1b[B', '\x1b[A']);
});

test('tree typing starts search and preserves shortcuts as text until Esc', () => {
  const s = setup(), typed = [];
  s.focus = { treeList: { selectedIndex: 0, filteredNodes: [1, 2] }, handleInput: key => typed.push(key) };
  s.keys(`jk\x0eglh\x10${esc}h`);
  assert.deepEqual(typed, ['j', 'k', '\x1b[B', 'g', 'l', 'h', '\x1b[A', '\x1b[1;5D']);
});

test('tree branch keys work outside search, labels and session renaming stay literal', () => {
  const s = setup(), typed = [];
  const list = { selectedIndex: 0, filteredNodes: [1, 2] };
  s.focus = { treeList: list, handleInput: key => typed.push(key) };
  s.keys(`hl/hljk${esc}`);
  assert.deepEqual(typed, ['\x1b[1;5D', '\x1b[1;5C', 'h', 'l', 'j', 'k']);
  s.focus.labelInput = {};
  s.keys('jk');
  s.focus = { mode: 'rename', sessionList: { selectedIndex: 0, filteredSessions: [1] }, handleInput: key => typed.push(key) };
  s.keys('qG');
  assert.deepEqual(typed.slice(-4), ['j', 'k', 'q', 'G']);
});

test('gs submits the restored queue once; gq only restores it', () => {
  const s = setup();
  s.idle = false;
  const queue = ['first\n\nsecond', 'edit me', '!check'];
  s.editor.onAction('app.message.dequeue', () => {
    if (queue.length) s.editor.setText(queue.shift());
  });
  s.keys('gsgqgs');
  assert.deepEqual(s.sent, ['first\n\nsecond']);
  assert.equal(s.editor.getText(), 'edit me');
  s.editor.setText('');
  s.keys('gs');
  assert.equal(s.editor.getText(), '!check');
  s.editor.setText('');
  s.keys('gs');
  assert.deepEqual(s.sent, ['first\n\nsecond']);
});

test('session commands require idle Pi and an empty draft', () => {
  const s = setup(tree);
  s.keys('gtgfgngr');
  s.idle = false;
  s.keys('gtgfgngrgN');
  assert.equal(s.editor.getText(), '');
  assert.match(s.notice, /Wait for Pi/);
  s.idle = true;
  s.keys(`idraft${esc}gtgfgngrgN`);
  assert.match(s.notice, /Clear draft/);
  assert.deepEqual(s.actions, ['tree', 'fork', 'new', 'resume']);
  assert.equal(s.editor.getText(), 'draft');
});

test('gN prefills /name and Enter confirms only while naming', () => {
  const s = setup();
  s.keys('gN');
  assert.equal(s.status, 'INSERT');
  assert.equal(s.editor.getText(), '/name ');
  s.keys('blue path\r');
  assert.deepEqual(s.sent, ['/name blue path']);
  assert.equal(s.status, 'NORMAL');
  s.keys(`gNblue${esc}a\r`);
  assert.equal(s.editor.getText(), '/name blue\n');
});

test('F forks before a user prompt or through an assistant reply, including sibling branches', async () => {
  const s = setup(tree);
  s.keys('K[[F');
  await s.finished;
  s.keys('KF');
  await s.finished;
  assert.deepEqual(s.forks, [['c', { position: 'before' }], ['g', { position: 'at' }]]);
  assert.deepEqual(s.navigated, []);
});

test('explicit yanks copy prompt text including collapsed pastes; changes and deletes stay local', () => {
  const s = setup();
  s.editor.setText('hello world');
  s.keys(`0yiwwvey0xciwnew${esc}dd`);
  assert.deepEqual(s.copied, ['hello', 'world']);
  const paste = '🚀abc'.repeat(900);
  s.editor.handleInput(`\x1b[200~${paste}\x1b[201~`);
  s.keys('yy');
  assert.equal(s.copied.at(-1), paste);
});

test('draft permits preview and yank but not a branch or submission', () => {
  const s = setup(tree);
  s.keys(`idraft${esc}gk`);
  assert.match(s.render(), /Clear draft/);
  s.keys('F\ry');
  assert.deepEqual(s.copied, ['reply']);
  assert.deepEqual(s.forks, []);
  assert.equal(s.editor.getText(), 'draft');
  s.keys('p');
  assert.equal(s.editor.getText(), 'draftreply');
  assert.deepEqual(s.sent, []);
  assert.deepEqual(s.navigated, []);
});

test('busy navigation, scrolling a long reply, and cancellation leave the leaf alone', async () => {
  const s = setup([msg('x', null, 'assistant', 'line\n'.repeat(10) + 'end')]);
  s.view.scrollTo(4);
  s.keys('gk');
  s.idle = false;
  s.keys('F\r');
  assert.deepEqual(s.forks, []);
  assert.match(s.render(), /Wait for Pi/);
  assert.equal(s.view.scrollTop, 0);
  s.keys('\x04');
  assert.equal(s.view.scrollTop, 2);
  s.keys(esc);
  assert.equal(s.view.scrollTop, 4);
  await s.finished;
  assert.deepEqual(s.navigated, []);
});

test('normal chords are visible, cancellable and leave the draft intact', () => {
  const s = setup();
  assert.equal(s.status, 'NORMAL');
  s.keys(`idraft${esc}g`);
  assert.equal(s.status, 'NORMAL  g_');
  s.keys(`${esc}gmgMMge`);
  assert.deepEqual(s.actions, ['cycleForward', 'cycleBackward', 'select']);
  assert.equal(s.level, 'high');
  s.keys('gE');
  assert.equal(s.level, 'medium');
  assert.equal(s.editor.getText(), 'draft');
});

test('typing modes follow the active prefix, not literal punctuation', () => {
  for (const [text, mode] of [['/jk', 'COMMAND'], ['@jk', 'MENTION'], ['!ls -l', 'SHELL'],
    ['isee @src/jk', 'MENTION'], ['iuser@example.com', 'INSERT'], ['ia/b', 'INSERT']]) {
    const s = setup();
    s.keys(text);
    assert.equal(s.status, mode);
    s.keys(esc);
    assert.equal(s.status, 'NORMAL');
  }
  const s = setup();
  s.keys('@\x7f');
  assert.equal(s.status, 'INSERT');
});

test('Ctrl-N/P navigate completions and Enter fills without submitting', () => {
  for (const prefix of ['/jk', '@jk']) {
    const s = setup(), e = s.editor;
    s.keys(prefix);
    assert.equal(e.getText(), prefix);
    e.setAutocompleteProvider({
      getSuggestions: () => null,
      applyCompletion(lines, line, col, item) {
        return { lines: [item.value + ' '], cursorLine: line, cursorCol: item.value.length + 1 };
      },
    });
    const items = ['a', 'b', 'c'].map(c => ({ value: prefix + c, label: prefix + c }));
    e.applyAutocompleteSuggestions({ prefix, items }, 'regular');
    s.keys('\x0e\x0e\x10\r');
    assert.equal(e.getText(), prefix + 'b ');
    assert.equal(s.status, 'INSERT');
    assert.deepEqual(s.sent, []);
    assert.deepEqual(s.actions, []);
  }
});

test('Enter inserts a newline in insert mode and submits in normal mode', () => {
  const s = setup();
  s.keys('ihello\rworld');
  assert.equal(s.status, 'INSERT');
  assert.equal(s.editor.getText(), 'hello\nworld');
  assert.deepEqual(s.sent, []);
  s.keys(`${esc}\r`);
  assert.deepEqual(s.sent, ['hello\nworld']);
  assert.equal(s.status, 'NORMAL');
});

test('Ctrl+Enter submits from insert or pending normal mode', () => {
  const s = setup();
  s.keys('ihello');
  s.editor.handleInput(send);
  assert.equal(s.status, 'NORMAL');
  s.keys(`iagain${esc}2d`);
  assert.equal(s.status, 'NORMAL  2d_');
  s.editor.handleInput(send);
  s.keys(`!pwd${esc}\r`);
  assert.deepEqual(s.sent, ['hello', 'again', '!pwd']);
  assert.equal(s.status, 'NORMAL');
});

test('Ctrl+Enter submits the selected command or mention, or the draft without a match', () => {
  for (const prefix of ['/mo', '@mo']) {
    const s = setup(), e = s.editor;
    s.keys(prefix);
    e.handleInput(send);
    assert.deepEqual(s.sent, [prefix]);
    s.keys(prefix);
    e.setAutocompleteProvider({
      getSuggestions: () => null,
      applyCompletion(lines, line, col, item) {
        return { lines: [item.value], cursorLine: line, cursorCol: item.value.length };
      },
    });
    const items = ['re', 'del'].map(end => ({ value: prefix + end, label: prefix + end }));
    e.applyAutocompleteSuggestions({ prefix, items }, 'regular');
    s.keys('\x0e');
    e.disableSubmit = true;
    e.handleInput(send);
    assert.equal(e.getText(), prefix);
    assert.deepEqual(s.sent, [prefix]);
    e.disableSubmit = false;
    e.handleInput(send);
    assert.deepEqual(s.sent, [prefix, prefix + 'del']);
    assert.equal(s.status, 'NORMAL');
  }
});

test('motions and changes compose across graphemes and lines', () => {
  const s = setup(), e = s.editor;
  e.setText('one two three\n🚀ab');
  s.keys('ggw');
  assert.deepEqual(e.getCursor(), { line: 0, col: 4 });
  s.keys('bjlh');
  assert.deepEqual(e.getCursor(), { line: 1, col: 0 });
  s.keys(`kwciwfour${esc}w.`);
  assert.equal(e.getText(), 'one four four\n🚀ab');
  s.keys('gg2dw');
  assert.equal(e.getText(), 'four\n🚀ab');
  s.keys('u');
  assert.equal(e.getText(), 'one four four\n🚀ab');
  s.keys('UyyGp');
  assert.equal(e.getText(), 'four\n🚀ab\nfour');
  s.keys('gg2dd');
  assert.equal(e.getText(), 'four');
});

test('visual selection follows the cursor in both directions without echoing text', () => {
  const s = setup(), e = s.editor;
  e.focused = true;
  e.setPaddingX(2);
  e.setText('a🚀bc');
  const row = () => e.render(20)[1].replace(/\x1b_pi:[^\x07]*\x07/g, '').trimEnd();
  s.keys('0lv2l');
  assert.equal(s.status, 'VISUAL');
  assert.equal(row(), '  a\x1b[44m🚀bc\x1b[49m');
  s.keys('0');
  assert.equal(row(), '  \x1b[44ma🚀\x1b[49mbc');
  s.keys(esc);
  assert.equal(row(), '  a🚀bc');
});

test('linewise highlighting spans wraps and empty lines, not adjacent rows', () => {
  const s = setup(), e = s.editor;
  e.setText('top\nabcdefghij\n\nbottom');
  s.keys('ggjVj');
  assert.equal(s.status, 'V-LINE');
  const rows = e.render(7).slice(1, -1).map(row => row.replace(/\x1b_pi:[^\x07]*\x07/g, '').trimEnd());
  assert.deepEqual(rows, ['top', '\x1b[44mabcdef\x1b[49m', '\x1b[44mghij\x1b[49m', '\x1b[44m \x1b[49m', 'bottom']);
  s.keys('d');
  assert.equal(e.getText(), 'top\nbottom');
});

test('visual, text objects and bracketed paste', () => {
  const s = setup(), e = s.editor;
  s.keys(`ia (foo) bar${esc}0wfodi(`);
  assert.equal(e.getText(), 'a () bar');
  s.keys('0vld');
  assert.equal(e.getText(), '() bar');
  const text = 'abc '.repeat(1000);
  e.setText('');
  e.handleInput(`\x1b[200~${text}\x1b[201~`);
  s.keys(`Itest ${esc}0x`);
  e.handleInput(send);
  assert.deepEqual(s.sent, [`est ${text.trim()}`]);
});
