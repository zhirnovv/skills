// A small repo, Deck serving it, and a browser on it. Each script is one
// walk through the real page; run them with deck/tests/run.py.
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.realpathSync(path.join(import.meta.dirname, '../../..'));
const { chromium } = createRequire(path.join(process.env.DECK_BROWSER || '.', 'x.js'))('playwright-core');

export const deckBin = path.join(HOME, 'bin/deck');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
export function ok(name, value, got = '') {
  if (!value) failed++;
  console.log((value ? 'ok   ' : 'FAIL ') + name, value ? '' : got);
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// extra({g, w, D, L, T}) adds to the repo before Deck starts. Returns the
// page and: g (git), w (write a file), D (the repo), T (its parent), L (60
// lines of code), B (Deck's address), url(query), shot(name), env, done().
export async function up(extra = () => {}) {
  const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deck-page-')));
  const D = path.join(T, 'demo');
  fs.mkdirSync(D);
  const g = (...a) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: D, stdio: ['ignore', 'pipe', 'pipe'] })
      .toString()
      .trim();
  const w = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(D, p)), { recursive: true });
    fs.writeFileSync(path.join(D, p), text);
  };
  const L = (n) => Array.from({ length: 60 }, (_, i) => `const ${n}${i} = ${i};`).join('\n') + '\n';

  g('init', '-qb', 'main');
  w('src/a.js', L('a'));
  w('src/b.js', L('b'));
  w('.gitignore', 'project/\n');
  g('add', '-A');
  g('commit', '-qm', 'base');
  g('checkout', '-qb', 'work');
  w('src/a.js', L('a').replace('a20 = 20', 'a20 = 2000'));
  g('commit', '-qam', 'edit a');
  w('src/b.js', L('b').replace('b30 = 30', 'b30 = 3000'));
  g('commit', '-qam', 'edit b');
  w('src/a.js', fs.readFileSync(D + '/src/a.js', 'utf8').replace('a40 = 40', 'a40 = 4000'));
  w('src/c.js', L('c'));
  w('project/materials/q.md', '<!-- deck-kind: question -->\n# Which one?\n\nPick.\n');
  w(
    'project/materials/toc.html',
    '<!doctype html><title>Toc</title><a id=go href="#far">far</a> <a id=ext href="https://example.com/x">ext</a> <a id=rel href="nope.txt">rel</a><div style="height:3000px"></div><h2 id=far>Far</h2>',
  );
  w('project/materials/n.md', '# Note\n\nText.\n');
  await extra({ g, w, D, L, T });

  const port = await freePort();
  const B = `http://127.0.0.1:${port}/`;
  const env = { ...process.env, DECK_STATE_DIR: T + '/state', DECK_ARCHIVE_DIR: T + '/archive' };
  const server = spawn('python3', ['-m', 'deck', '--wt', D, 'serve', '--host', '127.0.0.1', '--port', String(port)], {
    cwd: HOME,
    env,
    stdio: ['ignore', 'ignore', fs.openSync(T + '/log', 'w')],
  });
  process.on('exit', () => {
    server.kill();
    fs.rmSync(T, { recursive: true, force: true, maxRetries: 3 });
  });
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(B + 'api/worktrees');
      break;
    } catch {
      await sleep(100);
    }
  }
  const b = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  const c = await b.newContext({ viewport: { width: 1500, height: 900 } });
  const p = await c.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.stack || e.message));
  const shots = process.env.DECK_SHOTS; // a folder: keep screenshots there
  return {
    p,
    c,
    b,
    g,
    w,
    D,
    T,
    L,
    B,
    env,
    url: (q = '') => B + '?wt=' + encodeURIComponent(D) + q,
    shot: async (name) => {
      if (shots) await p.screenshot({ path: path.join(shots, name + '.png') });
    },
    done() {
      ok('no page errors', !errors.length, errors.join('\n'));
      process.exit(failed ? 1 : 0);
    },
  };
}
