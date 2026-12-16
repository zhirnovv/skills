// node --test vr-ui/tests: the controls' tooltips come from the key
// registry (keys/bindings.js ids, tooltip.js). A control names an action
// that exists, and no tooltip text spells a key by hand: a rebound key
// would leave it lying.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const UI = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir = UI) {
  const out = [];
  for (const n of readdirSync(dir).sort()) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) {
      if (n !== 'tests') out.push(...sources(p));
    } else if (/\.(js|html)$/.test(n)) {
      out.push(p);
    }
  }
  return out;
}
const FILES = sources().map((p) => ({ name: relative(UI, p), code: readFileSync(p, 'utf8') }));
const lineOf = (code, i) => code.slice(0, i).split('\n').length;

// The ids bindings.js gives map() (opt.id), and the essentials' places.
const BINDINGS = readFileSync(join(UI, 'keys', 'bindings.js'), 'utf8');
const IDS = new Set([...BINDINGS.matchAll(/\bid: '([^']+)'/g)].map((m) => m[1]));
const ESSENTIAL = [...BINDINGS.matchAll(/\bid: '([^']+)'[^}]*\bessential: (\d+)/g)].map((m) => [m[1], +m[2]]);

// Every action a control declares: data-action="a b" in HTML,
// 'data-action': 'a b' in a JS h() call.
function declared() {
  const out = [];
  for (const { name, code } of FILES) {
    for (const m of code.matchAll(/data-action['"]?\s*[:=]\s*(['"])([^'"]*)\1/g)) {
      for (const id of m[2].split(/\s+/).filter(Boolean)) out.push({ id, where: `${name}:${lineOf(code, m.index)}` });
    }
  }
  return out;
}

test('the registry has ids, and the controls name actions', () => {
  assert.ok(IDS.size >= 30, `only ${IDS.size} ids`);
  const d = declared();
  assert.ok(d.length >= 25, `only ${d.length} controls name an action`);
  // the controls the request names, at least
  for (const id of ['commit.older', 'commit.newer', 'commit.nextUnread', 'viewed.toggle', 'viewed.folder', 'files.inboxAll',
    'tree.collapseAll', 'tree.expandAll', 'compare.worktree', 'compare.head', 'diff.style', 'refresh', 'pane.files',
    'pane.threads', 'draft.send', 'thread.reopen', 'thread.send', 'threads.filterNext', 'graph.pick', 'help']) {
    assert.ok(d.some((x) => x.id === id), `no control names ${id}`);
  }
});

test('every declared action is a binding id', () => {
  const bad = declared().filter((x) => !IDS.has(x.id)).map((x) => `${x.where}: unknown action ${x.id}`);
  assert.deepEqual(bad, []);
});

test('the essentials card: 10 to 15 bindings, each place once', () => {
  assert.ok(ESSENTIAL.length >= 10 && ESSENTIAL.length <= 15, `${ESSENTIAL.length} essentials`);
  const places = ESSENTIAL.map(([, n]) => n);
  assert.equal(new Set(places).size, places.length, 'two essentials share a place');
});

// A key written into text: '(J)', '(]u)', '(Space c w)', '(zM in the
// files window)', '(Esc)', '(?)', 'Ctrl-h'. A word in parentheses does
// not count ('(old)', 'file(s)').
const KEY_IN_TEXT = /(?:^|[\s:])\((?:Space\b|Shift-|Ctrl-|Esc\b|\?\)|[\]\[][a-z\]\[]\)?|z[A-Za-z]\b|[A-Za-z]\)|[a-z]{2}\))/;
assert.match('Older (J)', KEY_IN_TEXT);
assert.match('Refresh (Space r)', KEY_IN_TEXT);
assert.match('next (]u)', KEY_IN_TEXT);
assert.match('Collapse (zM in the files window)', KEY_IN_TEXT);
assert.match('Close (Esc)', KEY_IN_TEXT);
assert.match('Resolve as fixed (sf)', KEY_IN_TEXT);
assert.doesNotMatch('line 1 (old)', KEY_IN_TEXT);
assert.doesNotMatch('file(s)', KEY_IN_TEXT);
assert.doesNotMatch('(≥80% similar)', KEY_IN_TEXT);

// The texts a tooltip shows: titles (attribute, h() attr, .title =), the
// data-tip lines (dataset tip, setTip, bindAction's), and the view
// filter's TITLE map.
function tooltipTexts() {
  const out = [];
  const pats = [
    /\btitle="([^"]*)"/g,
    /\btitle:\s*(?:[^,{}]*\?\s*)?(['"`])((?:(?!\1).)*)\1/g,
    /\.title\s*=\s*(?:[^;]*\?\s*)?(['"`])((?:(?!\1).)*)\1/g,
    /\btip:\s*(?:[^,{}]*\?\s*)?(['"`])((?:(?!\1).)*)\1/g,
    /\bsetTip\([^,]+,\s*(?:[^;]*?\?\s*)?(['"`])((?:(?!\1).)*)\1/g,
    /\bbindAction\([^;]*?,\s*(['"`])((?:(?!\1).)*)\1\)/g,
  ];
  for (const { name, code } of FILES) {
    if (name === 'keys/bindings.js') continue; // the registry itself names keys
    for (const re of pats) {
      for (const m of code.matchAll(re)) out.push({ text: m[2] ?? m[1], where: `${name}:${lineOf(code, m.index)}` });
    }
    // a whole line of a tooltip map: TITLE = { inbox: '…' }
    const t = /export const TITLE = \{([^}]*)\}/.exec(code);
    if (t) for (const m of t[1].matchAll(/'([^']*)'/g)) out.push({ text: m[1], where: `${name}: TITLE` });
  }
  return out;
}

test('no tooltip text hard-codes a key', () => {
  const texts = tooltipTexts();
  assert.ok(texts.length >= 20, `only ${texts.length} tooltip texts found: the patterns broke`);
  const bad = texts.filter((x) => KEY_IN_TEXT.test(x.text)).map((x) => `${x.where}: ${x.text}`);
  assert.deepEqual(bad, []);
});

test('a control that names an action carries no native title', () => {
  const bad = [];
  for (const { name, code } of FILES) {
    if (name.endsWith('.html')) {
      for (const m of code.matchAll(/<[a-z]+\b[^>]*>/g)) {
        if (/\bdata-action=/.test(m[0]) && /\btitle=/.test(m[0])) bad.push(`${name}:${lineOf(code, m.index)}`);
      }
    } else {
      code.split('\n').forEach((ln, i) => {
        if (/'data-action'/.test(ln) && /\btitle:/.test(ln)) bad.push(`${name}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(bad, []);
});
