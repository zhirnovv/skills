"""Run the real Pi fullscreen UI on a throwaway conversation (Python 3, Unix)."""
import argparse
import base64
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time


EDITOR = Path(__file__).resolve().parents[1] / 'extensions/vim.ts'


def fixture(root):
    stamp = '2026-01-01T00:00:00Z'
    entries = [dict(type='session', version=3, id='vim-test', cwd=str(root))]

    def add(role, text, parent=None):
        msg = dict(role=role, content=[dict(type='text', text=text)], timestamp=1767225600000)
        if role == 'assistant':
            cost = dict(input=0, output=0, cacheRead=0, cacheWrite=0, total=0)
            msg.update(api='openai-responses', provider='openai', model='gpt-4o-mini', stopReason='stop',
                       usage=dict(input=1, output=1, cacheRead=0, cacheWrite=0, totalTokens=2, cost=cost))
        entry_id = f'{len(entries):08x}'
        entries.append(dict(type='message', id=entry_id, parentId=parent, message=msg))
        return entry_id

    parent = None
    for i in range(1, 13):
        parent = add('user', f'Question {i:02d}: What is step {i}?', parent)
        link = ' [Example](https://example.org/a?q=1#step)' if i == 12 else ''
        parent = add('assistant', f'Answer {i:02d}: This is step {i}.{link}', parent)
    for color in ['blue', 'green']:
        prompt = add('user', f'Try the {color} path', parent)
        add('assistant', f'The {color} path ends here.', prompt)
    session = root / 'session.jsonl'
    session.write_text(''.join(json.dumps(dict(e, timestamp=stamp)) + '\n' for e in entries))
    return session


def check(cmd, root, env):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 48, 110, 0, 0))
    proc = subprocess.Popen(cmd, cwd=root, env=env, stdin=slave, stdout=slave, stderr=slave)
    os.close(slave)

    def step(keys, *expected):
        if keys:
            os.write(master, keys)
        output = bytearray()
        deadline = time.monotonic() + 8
        # Pi repaints changed rows only. Inspect fresh output after each key,
        # and drain the final layout/scroll repaint before the next step.
        while True:
            ready, _, _ = select.select([master], [], [], 0.15)
            if ready:
                try:
                    chunk = os.read(master, 65536)
                except OSError:
                    chunk = b''
                if not chunk:
                    break
                output.extend(chunk)
            elif all(s.encode() in output for s in expected):
                print('PASS', repr(keys) if keys else 'startup', *(repr(s) for s in expected))
                return output
            if time.monotonic() >= deadline:
                break
        text = re.sub(r'\x1b(?:\[[0-9;?<>]*[A-Za-z]|\].*?\x07)', '', output.decode(errors='replace'))
        raise AssertionError(f'{keys!r}: expected {expected!r}; terminal output: {text[-1600:]!r}')

    try:
        screen = step(b'', 'NORMAL', 'The green path ends here.')
        if sys.platform == 'linux':
            # Locate the labeled link in Pi's last paint, then send a left click.
            before = screen[:screen.rindex(b'Example')]
            move = list(re.finditer(rb'\x1b\[(\d+);1H', before))[-1]
            prefix = re.sub(rb'\x1b(?:\[[0-9;]*[A-Za-z]|\].*?(?:\x07|\x1b\\))', b'', before[move.end():])
            pos = f'\x1b[<0;{len(prefix) + 1};'.encode() + move[1]
            payload = base64.b64encode(b'https://example.org/a?q=1#step').decode()
            step(pos + b'M' + pos + b'm', f'\x1b]52;c;{payload}\x07', 'Link copied')
        step(b'idraft\x1b', 'draft')
        step(b'\x15', 'Jump to latest message')  # Ctrl+U in NORMAL
        step(b'\x04', 'The green path ends here.')  # A draft keeps Ctrl+D scrolling.
        step(b'\x03')
        step(b'/reload\x1b[13;5u', 'Reloaded')
        tree = step(b'gt', 'Session Tree', 'TREE Ctrl-N/P move')
        assert b'filters' not in tree and b'Type to search' not in tree
        step(b'[[', '(27/28)')
        step(b']]', '(25/28)')
        step(b'gg', '(1/28)')
        step(b'J', '(2/28)')
        step(b'K', '(1/28)')
        step(b'\x0e', '(2/28)')  # Ctrl+N
        step(b'\x10', '(1/28)')  # Ctrl+P
        search = step(b'jk', 'TREE /jk▏')
        assert b'Type to search' not in search
        step(b'\x7f', 'TREE /j▏')
        step(b'\x1b', 'TREE /j Ctrl-N/P move')  # Keep the filter visible.
        step(b'\x1b', '(1/28)', 'TREE Ctrl-N/P move')
        step(b'\x1b', 'NORMAL')
        step(b'gf', 'Fork from Message')
        step(b'gg', '(1/14)')
        step(b'\x0e', '(2/14)')
        step(b'G', '(14/14)')
        step(b'\x1b')
        # Headless Linux writes OSC 52 to our PTY, not the host clipboard.
        if sys.platform == 'linux':
            step(b'K', 'MESSAGES 26/26')
            payload = base64.b64encode(b'The green path ends here.').decode()
            step(b'y', f'\x1b]52;c;{payload}\x07', 'NORMAL')
        step(b'K', 'MESSAGES 26/26', '▶ assistant')
        step(b'gg', 'MESSAGES 1/26', '▶ user', 'Question 01:', 'Answer 02:')
        step(b'G', 'MESSAGES 26/26', '▶ assistant', 'The green path ends here.')
        step(b'[[', 'MESSAGES 25/26', 'Try the blue path', 'The blue path ends here.')
        step(b'\x1b', 'NORMAL', 'The green path ends here.')
        step(b']]', 'Try the blue path')
        step(b'\r', 'Navigated to selected point', 'Try the blue path')
        step(b'\x03')  # Clear the restored draft.
        step(b'K', 'MESSAGES', '▶ assistant')
        step(b'F', 'Forked to new session')
        step(b'gt', 'Session Tree', 'TREE Ctrl-N/P move')
        step(b'\x1b', 'NORMAL')
        step(b'gn', 'New session started')
        step(b'gNblue path\r', 'Session name set: blue path')
        step(b'gr', 'Resume Session')
        step(b'\x1b')
        os.write(master, b'\x04')
        assert proc.wait(timeout=5) == 0, 'Ctrl+D should exit Pi cleanly'
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        os.close(master)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--interactive', action='store_true', help='drive the fixture yourself instead of running checks')
    args = parser.parse_args()
    pi = shutil.which('pi')
    if not pi:
        parser.error('pi is not on PATH')
    with tempfile.TemporaryDirectory(prefix='vim-transcript-') as tmp:
        root = Path(tmp)
        # No inherited credentials, settings, plugins or real session history.
        env = dict(PATH=os.environ['PATH'], HOME=tmp, TERM='xterm-256color', LANG='en_US.UTF-8')
        cmd = [pi, '--offline', '--agent-dir', str(root / 'agent'), '--no-extensions', '--no-mcp',
               '--no-tools', '--no-context-files', '--no-skills', '--no-approve', '-e', str(EDITOR),
               '--session', str(fixture(root))]
        if args.interactive:
            raise SystemExit(subprocess.call(cmd, cwd=root, env=env))
        check(cmd, root, env)


if __name__ == '__main__':
    main()
