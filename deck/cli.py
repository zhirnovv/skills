"""deck command line. Standard library only.

Write verbs go straight through store.Store.apply (no HTTP), so they work
while the server is down. `serve` runs the server in the foreground; `open`
starts it in the background and prints the URL.
"""
import argparse
import hashlib
import json
import os
import shlex
import signal
import socket
import subprocess
import sys
import time
import urllib.parse
from datetime import datetime

from . import anchor, gitx, legacy, pin, store

DEFAULT_PORT = 4800
DEFAULT_HOST = "0.0.0.0"
CONTEXT_NOW = 10
PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class CliError(Exception):
    pass


# --- environment -------------------------------------------------------------

def state_dir():
    """$DECK_STATE_DIR or ~/.local/state/deck (pidfile and serve.log)."""
    return os.path.abspath(os.environ.get("DECK_STATE_DIR") or legacy.user_dir("state"))


def pidfile_path():
    return os.path.join(state_dir(), "serve.pid")


def log_path():
    return os.path.join(state_dir(), "serve.log")


def default_port():
    try:
        return int(os.environ.get("DECK_PORT") or DEFAULT_PORT)
    except ValueError:
        raise CliError(f"DECK_PORT is not a number: {os.environ['DECK_PORT']!r}")


def default_author():
    """An agent runs `deck` from its shell tool; a person types it at a
    terminal ($DECK_AS and --as override)."""
    said = os.environ.get("DECK_AS")
    if said:
        return store.LEGACY_AUTHORS.get(said, said)
    # Set by one agent whose commands may get a terminal.
    if os.environ.get("CLAUDECODE") == "1":
        return store.AGENT
    try:
        return store.USER if sys.stdin.isatty() else store.AGENT
    except (AttributeError, ValueError):
        return store.AGENT


def resolve_wt(path=None):
    """Worktree root: path given, else the git worktree containing cwd."""
    c = os.path.abspath(os.path.expanduser(path or os.getcwd()))
    if not os.path.isdir(c):
        raise CliError(f"{c} is not a directory")
    try:
        wt = gitx.toplevel(c)
    except gitx.GitError:
        hint = "" if path else "; cd into one or pass --wt PATH"
        raise CliError(f"{c} is not inside a git worktree{hint}") from None
    legacy.notes(wt)
    return wt


def norm_tid(tid):
    """'3', 'T-3', 't-003' -> 'T-003'."""
    s = str(tid).strip()
    if s[:2].upper() == "T-":
        s = s[2:]
    if not s.isdigit():
        raise CliError(f"bad thread id {tid!r} (want T-NNN)")
    return f"T-{int(s):03d}"


def parse_lines(s):
    """'42-47' or '42' -> [42, 47]."""
    a, sep, b = str(s).partition("-")
    try:
        lo = int(a)
        hi = int(b) if sep else lo
    except ValueError:
        raise CliError(f"bad --lines {s!r} (want N or N-M)")
    if lo < 1 or hi < lo:
        raise CliError(f"bad --lines {s!r}")
    return [lo, hi]


def rel_path(wt, p):
    """Repo-relative path: absolute paths and paths that exist relative to cwd are mapped into wt."""
    cand = os.path.abspath(os.path.expanduser(p))
    if os.path.isabs(p) or (os.path.exists(cand) and not os.path.exists(os.path.join(wt, p))):
        r = os.path.relpath(os.path.realpath(cand), os.path.realpath(wt))
        if r.startswith(".."):
            raise CliError(f"{p} is outside the worktree {wt}")
        return r
    return os.path.normpath(p)


def read_body(v, required):
    if v is None:
        if required:
            raise CliError("--body TEXT or --body - (stdin) is required")
        return None
    body = sys.stdin.read() if v == "-" else v
    if required and not body.strip():
        raise CliError("empty body")
    return body


def comment_body(args, wt, required):
    """A comment can show what a page can: pictures and Deck's elements."""
    from .artifacts import add_media, check_media
    from .templates import check_parts
    body = read_body(args.body, required)
    if body:
        check_parts(body)
        if args.media:
            add_media(wt, args.media)
        check_media(wt, body)
    elif args.media:
        raise CliError("--media needs a --body that shows the file")
    return body


# --- server process ------------------------------------------------------------

def _pid_alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    try:
        with open(f"/proc/{pid}/stat") as f:
            if f.read().rsplit(")", 1)[1].split()[0] == "Z":
                return False
    except (OSError, IndexError):
        pass
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read().replace(b"\0", b" ")
    except OSError:
        return True  # no /proc: trust kill(0)
    return b"serve" in cmd


def read_pidfile():
    try:
        with open(pidfile_path()) as f:
            info = json.load(f)
        info["pid"] = int(info["pid"])
        return info
    except (OSError, ValueError, KeyError, TypeError):
        return None


def write_pidfile(pid, port, host, repo=None):
    os.makedirs(state_dir(), exist_ok=True)
    store.atomic_write(pidfile_path(), json.dumps(
        {"pid": pid, "port": port, "host": host, "repo": repo, "code": code_stamp(),
         "started": store.now_iso()}) + "\n")


def code_stamp():
    """Names this copy of the code. A server started from another one (before
    the plugin was updated) is restarted by `deck open`."""
    root = os.path.dirname(os.path.abspath(__file__))
    seen = hashlib.sha256()
    for name in sorted(n for n in os.listdir(root) if n.endswith(".py")):
        with open(os.path.join(root, name), "rb") as f:
            seen.update(name.encode() + b"\0" + f.read())
    return seen.hexdigest()[:16]


def _is_deck(pid):
    """pid is a Deck server, not a process that reused its number."""
    try:
        with open(f"/proc/{pid}/cmdline", "rb") as f:
            cmd = f.read()
    except OSError:
        return False
    return any(b"\0-m\0" + name + b"\0serve\0" in cmd for name in (b"deck", b"vr"))


def serve_repo(wt=None):
    """The repo a server started from this environment serves: $DECK_REPO,
    else the repo of wt (default: the worktree containing cwd)."""
    env = os.environ.get("DECK_REPO")
    return os.path.realpath(env) if env else repo_of(resolve_wt(wt))


def repo_of(wt):
    """Main worktree of the repo wt belongs to (what the server's DECK_REPO must be)."""
    return gitx.main_worktree(wt)


def remove_pidfile(pid=None):
    info = read_pidfile()
    if info is None or pid is None or info["pid"] == pid:
        try:
            os.unlink(pidfile_path())
        except FileNotFoundError:
            pass


def running():
    """{pid, port, host, started} of the live server, or None (a stale pidfile is removed)."""
    info = read_pidfile()
    if info is None:
        if os.path.exists(pidfile_path()):
            remove_pidfile()
        return None
    if not _pid_alive(info["pid"]):
        remove_pidfile(info["pid"])
        return None
    return info


def port_open(port, host="127.0.0.1", timeout=0.3):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def free_port(port, exact=False):
    """port, or the next free one if another program has it. A server started
    on a taken port dies, and the link would open that other program."""
    for p in [port] if exact else range(port, port + 20):
        if not port_open(p):
            return p
    raise CliError(f"Port {port} is taken by another program. Pick another with --port")


def page_url(port, wt=None, base=None):
    u = f"http://localhost:{port}/"
    q = [f"{k}={urllib.parse.quote(v, safe='/')}" for k, v in (("wt", wt), ("base", base)) if v]
    return u + ("?" + "&".join(q) if q else "")


def _serve_argv(host, port):
    """Command that runs the server in the background (patched in tests)."""
    return ["nohup", sys.executable, "-m", "deck", "serve", "--host", host, "--port", str(port)]


def _log_tail(n=15):
    try:
        with open(log_path(), errors="replace") as f:
            return "".join(f.readlines()[-n:])
    except OSError:
        return ""


def start_background(host, port, wait=10.0, repo=None, home=None):
    """Start the server with nohup; returns its pidfile info once the port
    accepts. home is the worktree it is started for (DECK_HOME): the page
    falls back to it when its URL names no worktree, or one that is gone."""
    os.makedirs(state_dir(), exist_ok=True)
    env = dict(os.environ)
    if repo:
        env["DECK_REPO"] = repo
    if home:
        env["DECK_HOME"] = home
    # The daemon runs from ~: a relative path in the caller's env would
    # resolve there, not where the caller meant.
    for k in ("DECK_STATE_DIR", "DECK_ARCHIVE_DIR", "DECK_REPO"):
        if env.get(k):
            env[k] = os.path.abspath(env[k])
    env["PYTHONPATH"] = PLUGIN_ROOT + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    with open(log_path(), "ab") as log:
        log.write(f"--- deck serve {host}:{port} started {store.now_iso()}\n".encode())
        log.flush()
        p = subprocess.Popen(_serve_argv(host, port), stdin=subprocess.DEVNULL, stdout=log,
                             stderr=subprocess.STDOUT, env=env, cwd=os.path.expanduser("~"),
                             start_new_session=True)
    write_pidfile(p.pid, port, host, repo)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if p.poll() is not None:
            remove_pidfile(p.pid)
            raise CliError(f"deck serve exited with code {p.returncode}; {log_path()}:\n{_log_tail()}")
        if port_open(port):
            return read_pidfile() or {"pid": p.pid, "port": port, "host": host, "repo": repo}
        time.sleep(0.1)
    raise CliError(f"deck serve (pid {p.pid}) did not open port {port} within {wait:.0f}s; "
                   f"see {log_path()}")


def stop_server(timeout=5.0):
    """Stop the running server. Returns its pid, or None if none was running."""
    info = running()
    if info is None:
        return None
    pid = info["pid"]
    try:
        os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline and _pid_alive(pid):
            time.sleep(0.05)
        if _pid_alive(pid):
            os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    remove_pidfile(pid)
    return pid


# --- output ----------------------------------------------------------------------

def emit(args, data, text):
    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=2, default=str))
    elif text:
        print(text)


def _where(th):
    if th.get("scope") == "commit":
        span = gitx.short(th["start"]) + "…" if th.get("start") else ""
        return f"commit {span}{gitx.short(th['commit'])}"
    if th.get("scope"):
        return f"{th['path']} ({th['scope']})"
    ln = th.get("lines") or []
    rng = f"{ln[0]}-{ln[-1]}" if len(ln) == 2 and ln[0] != ln[1] else (str(ln[0]) if ln else "?")
    side = " (old)" if th.get("side") == "old" else ""
    return f"{th.get('path')}:{rng}{side}"


def format_row(th):
    if th.get("broken"):
        return f"{th['id']}  BROKEN  {th.get('file')}: {th.get('error')}"
    flags = []
    res = th.get("resolution") or {}
    if th["status"] == "resolved":
        flags.append(f"{res.get('kind')} by {res.get('by')}")
    else:
        flags.append(f"waiting on {th['waitingOn']}")
    flags.append(th.get("intent", ""))
    return f"{th['id']}  {th['status']:<8} {_where(th)}  [{', '.join(f for f in flags if f)}]  {store.first_line(th)}"


def public(th):
    """Thread dict for --json output."""
    return {k: v for k, v in th.items()}


# --- show --now ----------------------------------------------------------------------

def thread_text(th):
    """The thread file as text, for `deck show`. A NUL (the
    display copy of a binary snippet, from before deck knew binary files)
    becomes U+FFFD: a terminal mangles it and argv cannot carry it."""
    with open(th["file"], encoding="utf-8", errors="replace") as f:
        return f.read().rstrip("\n").replace("\0", "\ufffd")


def now_view(wt, th, live=None):
    """Anchor state and current code (resolved range +-10 lines) for a
    thread, against live (pin.live_targets, computed when not given)."""
    live = live or pin.live_targets(wt)
    side = th.get("side", "new")
    target, label = (live["old"], "merge-base") if side == "old" else (live["new"], "worktree")
    if th.get("scope") == "commit":
        target, label = live["head"], "HEAD"
    res = anchor.resolve(wt, th, target)
    out = {"state": res["state"], "path": res["path"], "side": side,
           "lines": res["lines"], "was": th.get("lines"), "target": label,
           "target_sha": res.get("target"), "binary": bool(res.get("binary")),
           "file_exists": True, "code": None, "suggested_commit": None}
    if th.get("scope"):
        i = pin.info(wt, th, live)
        if th["scope"] == "commit":
            out.update(where=_where(th), subject=th.get("subject"))
        return dict(out, scope=th["scope"], file_exists=i["fileExists"], pin=i["pin"], pin_why=i["why"])
    text = gitx.show_file(wt, res["target"], res["path"])
    out["file_exists"] = text is not None
    # Around the resolved range; when the lines are gone but the file is
    # not, around where they used to be (the nearest current code).
    rng = res["lines"] or th.get("lines")
    if text is not None and rng and not out["binary"] and not gitx.is_binary(text):
        t = text.splitlines()
        s, e = rng[0], rng[-1]
        lo, hi = max(1, s - CONTEXT_NOW), min(len(t), e + CONTEXT_NOW)
        if lo <= hi:
            out["code"] = {"start": lo, "end": hi, "lines": t[lo - 1:hi]}
    try:
        p = pin.info(wt, th, live)
        out["pin"], out["pin_why"] = p["pin"], p["why"]
    except gitx.GitError:
        out["pin"], out["pin_why"] = None, ""
    if th.get("status") == "open" and res["state"] in ("changed", "outdated") and side == "new":
        try:
            out["suggested_commit"] = anchor.suggest_resolving_commit(
                wt, th, worktree_tree=target)
        except gitx.GitError:
            pass
    return out


def format_now(now):
    rng = now["lines"]
    was = now["was"] or []
    lines = [f"## now ({now['target']}) · anchor: {now['state']}"]
    if now.get("pin"):
        lines.append(f"pin: {now['pin']}" + (f" ({now['pin_why']})" if now.get("pin_why") else ""))
    if now.get("scope") == "commit":
        lines.append(f"{now['where']} · {now.get('subject') or ''}")
    elif now.get("scope"):
        lines.append(f"{now['scope']} {now['path']}")
    elif now.get("binary"):
        lines.append(f"{now['path']}: binary file, no code excerpt.")
    elif rng:
        loc = f"{now['path']}:{rng[0]}-{rng[1]}"
        if was and list(was) != list(rng):
            loc += f" (was {was[0]}-{was[-1]})"
        lines.append(loc)
    elif not now.get("file_exists", True):
        lines.append(f"{now['path']}: file deleted (not in the {now['target']}); "
                     "the snippet above is as written.")
    else:
        lines.append(f"{now['path']}: the commented lines are no longer in this file "
                     "(the file still exists); the snippet above is as written."
                     + (" Nearest current code, around where they were:" if now.get("code") else ""))
    if now.get("suggested_commit"):
        lines.append(f"code changed since the comment; suggested resolving commit: {now['suggested_commit']}")
    code = now.get("code")
    if code:
        w = len(str(code["end"]))
        lines.append("")
        lines.append("```")
        for i, l in enumerate(code["lines"], code["start"]):
            mark = ">" if rng and rng[0] <= i <= rng[1] else " "
            lines.append(f"{mark} {i:>{w}}  {l}")
        lines.append("```")
    return "\n".join(lines)


# --- verbs ---------------------------------------------------------------------------

def _store(args):
    return store.Store(resolve_wt(args.wt))


def _author(args):
    return store.LEGACY_AUTHORS.get(args.as_, args.as_) or default_author()


def _require(st, tid):
    th = st.get(tid)
    if th is None:
        raise CliError(f"no thread {tid} in {st.threads_dir}")
    return th


def _list_rows(args, st):
    rows = st.list()
    me = _author(args)
    if args.open:
        rows = [t for t in rows if t.get("broken") or t.get("status") == "open"]
    if args.mine:
        rows = [t for t in rows if not t.get("broken") and t.get("waitingOn") == me]
    return rows


def cmd_list(args):
    st = _store(args)
    rows = _list_rows(args, st)
    data = {"wt": st.wt, "key": st.key, "threads": [public(t) for t in rows]}
    text = "\n".join(format_row(t) for t in rows) if rows else f"no threads ({st.key})"
    if getattr(args, "all_worktrees", False):
        # Every worktree of the repo with matching threads (the UI may be
        # reviewing a worktree other than the one the terminal sits in).
        found, lines = [], []
        for w in gitx.list_worktrees(st.wt):
            if w.get("bare") or not os.path.isdir(w["path"]):
                continue
            try:
                ws = store.Store(w["path"])
                wrows = _list_rows(args, ws)
            except (gitx.GitError, store.StoreError, OSError):
                continue
            if wrows:
                found.append({"wt": ws.wt, "key": ws.key, "threads": [public(t) for t in wrows]})
                lines.append(f"{ws.wt} ({ws.key}):")
                lines += ["  " + format_row(t) for t in wrows]
        data["worktrees"] = found
        text = "\n".join(lines) if lines else "no threads in any worktree"
    emit(args, data, text)
    return 0


def cmd_show(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    th = _require(st, tid)
    now = None
    if args.now and not th.get("broken"):
        now = now_view(st.wt, th)
    if args.json:
        data = public(th)
        if now is not None:
            data["now"] = now
        emit(args, data, None)
        return 0
    text = thread_text(th)
    if th.get("broken"):
        text += f"\n\n(broken: {th['error']})"
    if now is not None:
        text += "\n\n" + format_now(now)
    print(text)
    return 0


def _write_result(args, th, verb):
    c = (th.get("comments") or [{}])[-1]
    emit(args, public(th), f"{verb} {th['id']} {c.get('id', '')} ({th['file']})")
    return 0


def cmd_repin(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    th = _require(st, tid)
    lines = parse_lines(args.lines) if args.lines else None
    path = rel_path(st.wt, args.path) if args.path else None
    th = pin.repin(st, th, _author(args), lines=lines, path=path,  # StateError: main reports it
                   body=read_body(args.body, False) if args.body else None)
    return _write_result(args, th, "repinned")


def _sync_line(b, x, dry):
    """One line of `deck sync` text for item x of bucket b."""
    if b == "failed":
        return f"failed   {x['id']} {x['error']}"
    if b == "broken":
        return f"broken   {x['id']} {x['error']}"
    tail = f"[{x['intent']}] {x['title']}"
    loc = _where(x) if x.get("scope") else f"{x['path']}:{x['was']}"
    now = pin._rng(x.get("lines")) if x.get("lines") else None
    if b in ("outdated", "lost") and now and now != x["was"]:
        loc = f"{x['path']}:{now} (was {x['was']})"  # where the code is now, to open
    if b == "repinned":
        return f"{'would repin' if dry else 'repinned'} {x['id']} {x['from']} → {x['to']}"
    if b == "outdated":
        sc = x.get("suggestedCommit")
        hint = f" ({'uncommitted edit' if sc == 'worktree' else 'commit ' + sc})" if sc else ""
        return f"outdated {x['id']} {loc} {x['why']}{hint} {tail}"
    if b == "orphan":
        to = x.get("repinTo")
        if to:
            loc += f" → {to[0]}-{to[-1]}?" if to[0] != to[-1] else f" → {to[0]}?"
        return f"orphan   {x['id']} {loc} {x['why']} {tail}"
    return f"lost     {x['id']} {loc} {x['why']} {tail}"


def format_sync(rep):
    c = rep["counts"]
    head = f"sync {rep['key']} @{rep['head'] or 'unborn'}"
    if not c["open"] and not rep["broken"]:
        return f"{head}: no open threads"
    names = (("open", "open"), ("ok", "ok"), ("repinned", "would repin" if rep["dry"] else "repinned"),
             ("outdated", "outdated"), ("orphan", "orphan"), ("lost", "lost"),
             ("failed", "failed"), ("broken", "broken"))
    out = [f"{head}: " + " · ".join(f"{c[k]} {w}" for k, w in names if c[k])]
    for b in pin.BUCKETS:
        out += [_sync_line(b, x, rep["dry"]) for x in rep[b]]
    return "\n".join(out)


def cmd_sync(args):
    st = _store(args)
    try:
        rep = pin.sync(st, _author(args), dry=args.dry_run)
    except store.StateError as e:
        if args.json:
            print(json.dumps({"error": str(e), "held": True}, separators=(",", ":")))
        print(f"deck: {e}", file=sys.stderr)
        return 1
    if args.json:
        print(json.dumps(rep, ensure_ascii=False, separators=(",", ":"), default=str))
    else:
        print(format_sync(rep))
    return 0


def cmd_discard(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = read_body(args.body, False) if args.body else None
    th = _resolve(st, {"op": "resolve", "thread": tid, "kind": "discarded", "body": body}, _author(args))
    return _write_result(args, th, "discarded")


def _resolve(st, op, author):
    """Apply a resolve op; clearing (kind discarded) only a thread that no
    longer sits on its code, the server's rule (pin.NEEDS), checked and
    written under one lock."""
    held = live = None
    if op.get("kind") == "discarded":  # reads the whole worktree: not under the repo's lock
        held, live = pin.why_held(st.wt), pin.live_targets(st.wt)
    with st.lock():
        if op.get("kind") == "discarded":
            th = st.get(op["thread"])
            p = pin.pin_of(st.wt, th, live) if th and th.get("status") == "open" and not th.get("broken") else None
            why = pin.why_not_discard(st.wt, th, held, p)
            if why:
                raise CliError(why)
        return st.apply(op, author)


def cmd_comment(args):
    st = _store(args)
    if args.commit:
        if args.path or args.side == "old":
            raise CliError("--commit takes no path or old side")
    elif not args.path or args.start:
        raise CliError("use --path with --lines or --scope, or --commit with optional --from")
    path = rel_path(st.wt, args.path) if args.path else None
    lines = parse_lines(args.lines) if args.lines else None
    body = comment_body(args, st.wt, True)
    try:
        anc = (anchor.capture_commit(st.wt, args.commit, args.start) if args.commit else
               anchor.capture_path(st.wt, path, args.scope, args.side) if args.scope
               else anchor.capture(st.wt, path, lines, side=args.side))
    except ValueError as e:
        raise CliError(str(e))
    author = _author(args)
    th = st.apply({"op": "create", "anchor": anc, "body": body}, author)
    return _write_result(args, th, "created")


def cmd_reply(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = comment_body(args, st.wt, True)
    author = _author(args)
    th = st.apply({"op": "comment", "thread": tid, "body": body}, author)
    return _write_result(args, th, "replied")


def cmd_resolve(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = comment_body(args, st.wt, False)
    author = _author(args)
    op = {"op": "resolve", "thread": tid, "kind": args.kind, "commit": args.commit,
          "body": body}
    th = _resolve(st, op, author)
    return _write_result(args, th, "resolved")


def cmd_reopen(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = read_body(args.body, False)
    author = _author(args)
    th = st.apply({"op": "reopen", "thread": tid, "body": body}, author)
    return _write_result(args, th, "reopened")


def cmd_check(args):
    st = _store(args)
    probs = st.check()
    lines = []
    for p in probs:
        lines.append(f"{p['id']}  {p['file']}")
        lines += [f"    {x}" for x in p["problems"]]
    emit(args, {"wt": st.wt, "key": st.key, "problems": probs},
         "\n".join(lines) if probs else f"ok: {len(st.list())} thread(s) in {st.threads_dir}")
    return 1 if probs else 0


def cmd_restore(args):
    wt = resolve_wt(args.wt)
    st = store.Store(wt, args.key)
    if not st.has_archive():
        raise CliError(f"no archive for {args.key} at {st.archive_dir}")
    done = st.restore(overwrite=args.overwrite)
    emit(args, {"wt": st.wt, "key": st.key, "restored": done},
         f"restored {len(done)} thread(s) into {st.threads_dir}" +
         (": " + " ".join(done) if done else ""))
    return 0


def cmd_status(args):
    info = running()
    if info is None:
        emit(args, {"running": False, "pidfile": pidfile_path(), "log": log_path()},
             "deck serve is not running")
        return 1
    url = page_url(info["port"])
    emit(args, dict(info, running=True, url=url, log=log_path()),
         f"deck serve running: pid {info['pid']}, port {info['port']}, since {info.get('started')}\n"
         f"{url}\nlog: {log_path()}")
    return 0


def cmd_stop(args):
    pid = stop_server()
    emit(args, {"stopped": pid is not None, "pid": pid},
         f"stopped deck serve (pid {pid})" if pid else "deck serve is not running")
    return 0


def cmd_artifact(args):
    from .artifacts import MAX_SIZE, PREFIX, add_media, save
    from .templates import KINDS, render
    if (args.commit or args.media) and not args.name:
        raise CliError("--commit and --media need an output name")
    if not args.kind:
        rows = [{"kind": key, "label": t.label,
                 "input": "JSON" if t.block else "Markdown"} for key, t in KINDS.items()]
        lines = [f"{r['kind']:<13} {r['input']:<9} {r['label']}" for r in rows]
        emit(args, rows, "\n".join(lines + ["", "deck artifact KIND for an example. Save with deck artifact KIND NAME < input"]))
        return
    template = KINDS[args.kind]
    if not args.name:
        example = template.example()
        emit(args, example, json.dumps(example, ensure_ascii=False, indent=2) if template.block else example.rstrip())
        return
    wt = resolve_wt(args.wt)
    name = args.name
    if not name.lower().endswith(template.extension):
        if name.lower().endswith((".md", ".html")):
            raise CliError(f"{args.kind} produces {template.extension} files")
        name += template.extension
    sha = None
    if args.commit:
        if args.commit.startswith("-"):
            raise CliError("Expected a commit ref")
        sha = gitx.commit_sha(wt, args.commit)
    if sys.stdin.isatty():
        raise CliError(f"Read an example with deck artifact {args.kind}, then pass content on stdin")
    raw = sys.stdin.read(MAX_SIZE + 1)
    if len(raw) > MAX_SIZE:
        raise CliError("Artifact input exceeds 4 MiB")
    try:
        content = json.loads(raw) if template.block else raw
        document = render(args.kind, content, sha)
        if args.media:
            add_media(wt, args.media)
        save(wt, name, document)
    except (ValueError, OSError, RecursionError) as e:
        raise CliError(f"Cannot save {args.kind}: {e}") from e
    result = {"wt": wt, "path": PREFIX + name, "name": name, "commit": sha}
    server = running()
    if server and server.get("repo") == repo_of(wt):
        result["url"] = page_url(server["port"], wt, args.base) + "#artifact=" + urllib.parse.quote(name, safe="")
    emit(args, result, result.get("url", result["path"]))


def cmd_archive(args):
    from .artifacts import archived, move_artifact, artifacts
    wt = resolve_wt(args.wt)
    if not args.names:
        items = archived(wt)
        emit(args, {"items": items}, "\n".join(f"{i['name']}  {i['title']}" for i in items) or "No archived artifacts")
        return
    shelved = {i["name"]: i for i in archived(wt)} if args.restore else {}
    for name in args.names:
        try:
            item = shelved[name] if args.restore else artifacts(wt, name)
        except (KeyError, FileNotFoundError):
            raise CliError(f"No {'archived' if args.restore else 'active'} artifact named {name}") from None
        move_artifact(wt, name, item["revision"], args.restore)
    verb = "restored" if args.restore else "archived"
    emit(args, {verb: args.names}, f"{verb} " + " ".join(args.names))


def cmd_carry(args):
    from .artifacts import PREFIX, carry
    wt = resolve_wt(args.wt)
    source = os.path.abspath(os.path.expanduser(args.source))
    result = carry(wt, source)
    lines = [f"from {result['from']} to {os.path.join(wt, PREFIX)}"]
    for key, label in (("copied", "copied"), ("same", "already the same"),
                       ("differs", "differs, combine by hand"),
                       ("archivedHere", "archived here, not brought back"),
                       ("archivedThere", "archived there, still active here")):
        if result[key]:
            lines.append(f"{label}: " + " ".join(result[key]))
    emit(args, {"wt": wt, **result}, "\n".join(lines))


def cmd_order(args):
    from .artifacts import artifacts, reorder
    wt = resolve_wt(args.wt)
    if args.names or args.before is not None or args.after is not None or args.remove:
        reorder(wt, args.names, before=args.before, after=args.after, remove=args.remove)
    items = artifacts(wt)
    rows = [f"{str(item.get('step', '-')):>3}  {item['name']}  {item['title']}" for item in items]
    empty = "No active artifacts"
    main = repo_of(wt)
    if not items and os.path.realpath(main) != os.path.realpath(wt) and (n := len(artifacts(main))):
        empty += f". The main worktree has {n}. Bring them here with: deck carry {shlex.quote(main)}"
    emit(args, {"items": items}, "\n".join(rows) or empty)


def _is_newer(date, updated):
    return datetime.fromisoformat(date.replace("Z", "+00:00")).timestamp() > updated


def cmd_now(args):
    """Everything known about the branch, and what is left to do."""
    from . import context, reasons
    from .artifacts import artifacts
    wt = resolve_wt(args.wt)
    try:
        found = context.read(wt)
        data = found["overview"]
        stale = context.check(data, wt) if data else []
        pages = artifacts(wt)
    except (OSError, ValueError) as e:
        raise CliError(str(e)) from e
    commits = reasons.commits(wt)
    dirty = len([x for x in gitx.run(wt, ["status", "--porcelain", "-z", "--no-renames"]).split("\0") if x])
    late = sum(_is_newer(c["date"], found["updated"]) for c in commits) if found["updated"] else 0
    threads = [t for t in store.Store(wt).list() if t.get("broken") or t.get("status") == "open"]
    waiting = [t for t in threads if t.get("waitingOn") == store.AGENT]
    notes = [p for p in gitx.run(wt, ["ls-files", "-co", "--exclude-standard", "-z", "--", "knowledge/"]).split("\0") if p.endswith(".md")]
    missing = [c for c in commits if not c["reason"]]

    branch = gitx.current_branch(wt) or "detached"
    out = [f"{branch}  {len(commits)} commits since {gitx.base_ref(wt)}" + (f", {dirty} files uncommitted" if dirty else ""), ""]
    if data:
        out += [data["title"], data["summary"]] if data.get("title") and data.get("summary") else []
        for key, label in (("attention", "Attention"), ("added", "Added")):
            out += [f"  {label}: {x.get('title')}. {x.get('text')}" + (f" ({x['page']})" if x.get("page") else "") + (f" (proof: {x['proof']})" if x.get("proof") else "") for x in data.get(key, [])]
        for key, label in (("next", "Next up"), ("keep", "Must stay true")):
            out += [f"  {label}: {x}" for x in data.get(key, [])]
    else:
        out.append(found["problem"] or (found["text"].strip() if found["text"].strip() else "No overview yet"))
    out.append("")
    if commits:
        out.append("Commits, oldest first")
        shown = commits[-20:]
        out += [f"  … {len(commits) - 20} older: deck note"] if len(commits) > 20 else []
        out += [f"  {c['short']}  {c['subject']}" + (f"\n           {c['reason'].splitlines()[0]}" if c["reason"] else "") for c in shown]
    out += ["Open threads"] + ["  " + format_row(t) for t in threads] if threads else []
    out += ["Pages in project/materials/"] + [f"  {p['name']}  {p['title']}" for p in pages] if pages else []
    out += [f"Shared notes: {len(notes)} in knowledge/"] if notes else []

    todo = []
    if waiting:
        todo.append(f"{len(waiting)} threads wait on you: deck show {waiting[0]['id']} --now")
    if not data and (commits or dirty):
        todo.append("The branch has no overview: deck context --example")
    elif late:
        todo.append(f"The overview is {late} commits behind: deck context --set")
    todo += ["Fix the overview: " + line for line in stale]
    if missing:
        todo.append(f"{len(missing)} commits have no reason. If one isn't obvious: deck note {missing[-1]['short']} 'Why'")
    out += ["", "To do"] + ["  " + line for line in todo] if todo else []
    emit(args, {"wt": wt, "branch": branch, "base": gitx.base_ref(wt), "uncommitted": dirty, "overview": data, "text": found["text"],
                "behind": late, "commits": commits, "threads": [public(t) for t in threads],
                "pages": [{"name": p["name"], "title": p["title"]} for p in pages], "knowledge": notes, "todo": todo}, "\n".join(out))


def cmd_note(args):
    from . import reasons
    wt = resolve_wt(args.wt)
    if args.carry:
        if args.commit:
            raise CliError("--carry takes the old branch only")
        result = reasons.carry(wt, gitx.commit_sha(wt, args.carry))
        lines = [f"carried  {c['short']} to {c['to']}  {c['subject']}" for c in result["carried"]]
        lines += [f"left     {c['short']}  {c['subject']}\n         {c['reason']}" for c in result["left"]]
        if result["left"]:
            lines.append("Give those that still matter to a new commit: deck note SHA 'Why'")
        return emit(args, result, "\n".join(lines) or "No reasons to carry")
    if not args.commit:
        rows = reasons.commits(wt)
        return emit(args, {"commits": rows}, "\n".join(f"{c['short']}  {c['subject']}\n         {c['reason'] or 'No reason'}" for c in rows)
                    or "No commits on this branch")
    if args.commit.startswith("-"):
        raise CliError("Expected a commit ref")
    sha = gitx.commit_sha(wt, args.commit)
    if args.drop:
        old = reasons.drop(wt, sha)
        return emit(args, {"commit": sha, "was": old}, f"Dropped: {old}" if old else "It had no reason")
    if args.text is None:
        text = reasons.get(wt, sha)
        return emit(args, {"commit": sha, "reason": text}, text or "No reason")
    text = sys.stdin.read() if args.text == "-" else args.text
    old = reasons.put(wt, sha, text, replace=args.replace)
    emit(args, {"commit": sha, "reason": text.strip(), "was": old}, "Saved" + (f". It was: {old}" if old and old != text.strip() else ""))


def cmd_context(args):
    from . import context
    if args.example:
        emit(args, context.EXAMPLE, json.dumps(context.EXAMPLE, ensure_ascii=False, indent=2))
        print(context.rules(), file=sys.stderr)
        return
    wt = resolve_wt(args.wt)
    try:
        if args.init:
            context.prepare(wt)
        if args.save or args.set:
            if sys.stdin.isatty():
                raise CliError("Read an example with deck context --example, then pass yours on stdin")
            raw = sys.stdin.read(context.MAX_SIZE + 1)
            context.save(wt, context.merge(wt, raw) if args.set else raw)
            old_path = os.path.join(wt, context.OLD)
            old = os.path.exists(old_path) and os.path.getsize(old_path) > 0
            emit(args, {"path": context.NAME}, context.NAME + (
                f"\n{context.OLD} is no longer shown. Move over what still matters, then delete it." if old else ""))
            return
        found = context.read(wt)
        stale = context.check(found["overview"], wt) if found["overview"] else []
    except (OSError, ValueError) as e:
        raise CliError(str(e)) from e
    if found["problem"]:
        raise CliError(found["problem"])
    data = found["overview"]
    text = json.dumps(data, ensure_ascii=False, indent=2) if data else found["text"]
    emit(args, {"overview": data, "text": found["text"], "stale": stale},
         text or "No context yet. deck context --example shows one")
    for line in stale:
        print("Out of date: " + line, file=sys.stderr)


def _level(args, wt):
    """The part of a link that names a commit, its files or one file."""
    out = ""
    if args.commit:
        if args.guide or args.artifact is not None or args.structure:
            raise CliError("--commit goes with --code or on its own")
        if args.commit.startswith("-"):
            raise CliError("Expected a commit ref")
        out = "&mode=commits&to=" + gitx.commit_sha(wt, args.commit)
    if args.code is None:
        return out + ("&view=structure" if args.structure or args.commit else "")
    from .context import code_problem
    path, _, name = args.code.partition("#")
    # A commit may hold a file or a name the worktree no longer does.
    why = code_problem(None if args.commit else wt, args.code)
    if why:
        raise CliError(f"{args.code}: {why}")
    out += ("" if args.commit else "&mode=worktree") + "&file=" + urllib.parse.quote(path, safe="/")
    return out + ("&at=" + urllib.parse.quote(name, safe="") if name else "")


def _start_overview(wt):
    """An empty overview to fill in, where there is none. Opening Deck
    never fails over it (a tracked project/, a read-only folder)."""
    from . import context
    try:
        context.start(wt)
    except (OSError, ValueError, gitx.GitError):
        pass


def cmd_open(args):
    wt = resolve_wt(args.worktree or args.wt)
    _start_overview(wt)
    if args.guide:
        from .artifacts import artifacts
        args.artifact = next((a["name"] for a in artifacts(wt) if "step" in a), None)
        if not args.artifact:
            raise CliError("No reading guide yet. Run deck order FILENAME ... first.")
    if args.artifact is not None:
        from .artifacts import artifacts
        try:
            artifacts(wt, args.artifact)
        except FileNotFoundError as e:
            raise CliError(str(e)) from e
    level = _level(args, wt)
    port = args.port or default_port()
    repo = repo_of(wt)
    started = False
    os.makedirs(state_dir(), exist_ok=True)
    # One at a time: two opens at once would both start a server.
    with store.flock(os.path.join(state_dir(), "open.lock")):
        info = running()
        if info and info.get("code") != code_stamp() and _is_deck(info["pid"]) and \
                (not info.get("repo") or os.path.realpath(info["repo"]) == repo):
            stop_server()
            args.host, port, info = info.get("host") or args.host, info["port"], None
        if info is None:
            info = start_background(args.host, free_port(port, exact=bool(args.port)), repo=repo, home=wt)
            started = True
    if not started and info.get("repo") and os.path.realpath(info["repo"]) != repo:
        # The server only serves worktrees of one repo; its URL would 400.
        raise CliError(f"deck serve (pid {info['pid']}, port {info['port']}) serves {info['repo']}, "
                       f"not {repo}; `deck stop` it first, or start a second server with its own "
                       f"state dir: DECK_STATE_DIR=<dir> deck open {wt} --port <other port>")
    url = page_url(info["port"], wt, args.base)
    url += level
    if args.artifact:
        url += "#artifact=" + urllib.parse.quote(args.artifact, safe="")
        if args.guide:
            url += "&guide=1"
    base_found = gitx.base_found(wt)
    if not base_found and not args.json:
        print(f"warning: base {gitx.base_ref(wt)} not found (or shares no history with HEAD); "
              "the diff starts at the root commit. Pick another with --base REF, e.g. --base origin/main.",
              file=sys.stderr)
    emit(args, {"url": url, "pid": info["pid"], "port": info["port"], "started": started,
                "wt": wt, "log": log_path(), "baseRef": gitx.base_ref(wt),
                "baseFound": base_found}, url)
    return 0


def cmd_serve(args):
    port = args.port or default_port()
    from . import server  # written separately; imported only when serving
    info = running()
    if info is not None and info["pid"] != os.getpid():
        raise CliError(f"deck serve is already running (pid {info['pid']}, port {info['port']}); "
                       "use `deck stop` first")
    repo = serve_repo(getattr(args, "wt", None))
    try:
        _start_overview(os.environ.get("DECK_HOME") or resolve_wt(args.wt))
    except (CliError, gitx.GitError):
        pass  # not started from a worktree
    me = os.getpid()
    write_pidfile(me, port, args.host, repo)

    def _term(signum, frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, _term)
    try:
        server.serve(host=args.host, port=port, repo=repo)
    except KeyboardInterrupt:
        pass
    finally:
        remove_pidfile(me)
    return 0


# --- parser --------------------------------------------------------------------------

def _common():
    p = argparse.ArgumentParser(add_help=False)
    p.add_argument("--json", action="store_true", default=argparse.SUPPRESS,
                   help="machine-readable output")
    p.add_argument("--wt", metavar="PATH", default=argparse.SUPPRESS,
                   help="worktree (default: the one containing cwd)")
    p.add_argument("--base", metavar="REF", default=argparse.SUPPRESS,
                   help="diff base (default: $DECK_BASE, else the remote's default branch); "
                        "open puts it in the page URL")
    p.add_argument("--as", dest="as_", choices=("user", "agent", "claude"), metavar="{user,agent}",  # legacy: claude
                   default=argparse.SUPPRESS, help="author of writes (default: user at a terminal, else agent)")
    return p


def build_parser():
    common = _common()
    ap = argparse.ArgumentParser(prog="deck", parents=[common],
                                 description="What is known about this branch, and what is left to do. A verb does one thing.")
    sub = ap.add_subparsers(dest="verb", metavar="VERB")
    ap.set_defaults(fn=cmd_now)  # deck on its own

    def add(name, fn, help_):
        p = sub.add_parser(name, parents=[common], help=help_, description=help_)
        p.set_defaults(fn=fn)
        return p

    def body(p, help_="comment text, or - to read stdin"):
        p.add_argument("--body", metavar="TEXT|-", help=help_)

    def media(p):
        p.add_argument("--media", metavar="FILE", nargs="+", help="pictures and recordings to copy into project/materials/media/ and show in the comment")

    from .templates import KINDS
    p = add("artifact", cmd_artifact, "list Deck kinds, print an example, or save a new artifact from stdin")
    p.add_argument("kind", nargs="?", choices=KINDS)
    p.add_argument("name", nargs="?", help="new filename in project/materials/ (extension optional)")
    p.add_argument("--commit", metavar="REF", help="label this snapshot with a resolved Git commit")
    p.add_argument("--media", metavar="FILE", nargs="+", help="pictures and recordings (png, jpg, gif, webp, webm, mp4) to copy into media/. "
                   "Show one with ![What it shows](media/FILE), and a before and after in two cells of a table row or in <deck-compare before=media/A after=media/B>")
    p = add("order", cmd_order, "show reading order or move active filenames to the front of the guide")
    position = p.add_mutually_exclusive_group()
    position.add_argument("--before", metavar="NAME", help="insert before this artifact")
    position.add_argument("--after", metavar="NAME", help="insert after this artifact")
    position.add_argument("--remove", action="store_true", help="remove from the guide only")
    p.add_argument("names", metavar="NAME", nargs="*", help="exact filenames in reading order")
    p = add("archive", cmd_archive, "put artifacts aside, or list archived ones")
    p.add_argument("--restore", action="store_true", help="make archived artifacts active again")
    p.add_argument("names", metavar="NAME", nargs="*", help="exact filenames")
    p = add("carry", cmd_carry, "bring another worktree's artifacts here, also after it was removed; never overwrites")
    p.add_argument("source", metavar="WORKTREE", help="path of the worktree to copy from")
    p = add("note", cmd_note, "read or set why a commit exists")
    p.add_argument("commit", metavar="SHA", nargs="?", help="leave out to list the branch's commits and their reasons")
    p.add_argument("text", metavar="WHY", nargs="?", help="the reason, or - for stdin; leave out to read it")
    p.add_argument("--replace", action="store_true", help="rewrite a reason that is there")
    p.add_argument("--drop", action="store_true", help="remove it")
    p.add_argument("--carry", metavar="OLD", help="after rewriting commits: bring the reasons from the old branch")
    p = add("context", cmd_context, "read or save this branch's context, shown as its overview")
    p.add_argument("--example", action="store_true", help="print one to adapt, with its rules")
    p.add_argument("--save", action="store_true", help="check the JSON on stdin and save it")
    p.add_argument("--set", action="store_true", help="like --save, for only the fields given; null removes one")
    p.add_argument("--init", action="store_true", help="prepare the local folders and ignores")
    p = add("open", cmd_open, "start the server if needed and print the page URL")
    target = p.add_mutually_exclusive_group()
    target.add_argument("--structure", action="store_true", help="link to all changes and their files")
    target.add_argument("--code", metavar="PATH[#NAME]", help="link to a file, or a function or value in it")
    p.add_argument("--commit", metavar="SHA", help="link to one commit, or with --code to the file in it")
    target.add_argument("--guide", action="store_true", help="open the first step in the reading guide")
    target.add_argument("--artifact", metavar="NAME", help="open a local .md or .html file in project/materials/")
    p.add_argument("worktree", nargs="?", help="worktree to open (default: --wt or cwd's)")
    p.add_argument("--port", type=int)
    p.add_argument("--host", default=DEFAULT_HOST)
    p = add("serve", cmd_serve, "run the server in the foreground")
    p.add_argument("--port", type=int)
    p.add_argument("--host", default=DEFAULT_HOST)
    add("status", cmd_status, "is the server running (exit 1 if not)")
    add("stop", cmd_stop, "stop the background server")

    p = add("list", cmd_list, "list threads")
    p.add_argument("--open", action="store_true", help="open threads only")
    p.add_argument("--mine", action="store_true", help="threads waiting on --as (default author)")
    p.add_argument("--all-worktrees", action="store_true",
                   help="also list matching threads of every worktree of the repo (JSON: worktrees[])")
    p = add("show", cmd_show, "print a thread file")
    p.add_argument("thread")
    p.add_argument("--now", action="store_true", help="add the anchor state and current code")

    p = add("comment", cmd_comment, "open a thread on lines, a path, a commit or a commit range")
    p.add_argument("--path")
    p.add_argument("--from", dest="start", help="inclusive start of a range ending at --commit")
    location = p.add_mutually_exclusive_group(required=True)
    location.add_argument("--commit", help="commit to discuss")
    location.add_argument("--lines", metavar="N[-M]")
    location.add_argument("--scope", choices=("file", "folder"))
    p.add_argument("--side", choices=("new", "old"), default="new")
    body(p)
    media(p)
    p = add("reply", cmd_reply, "append a comment to a thread")
    p.add_argument("thread")
    body(p)
    media(p)
    p = add("resolve", cmd_resolve, "resolve a thread")
    p.add_argument("thread")
    p.add_argument("--kind", choices=store.RES_KINDS, default="manual")
    p.add_argument("--commit", metavar="SHA|worktree")
    body(p, "optional closing comment, or - for stdin")
    media(p)
    p = add("reopen", cmd_reopen, "reopen a resolved thread")
    p.add_argument("thread")
    body(p, "optional comment, or - for stdin")
    p = add("repin", cmd_repin, "re-anchor a thread on the current code (default: where its code is now)")
    p.add_argument("thread")
    p.add_argument("--lines", metavar="N[-M]", help="lines in the current file to pin to")
    p.add_argument("--path", help="file to pin to (default: the thread's)")
    body(p, "optional note, or - for stdin")
    p = add("sync", cmd_sync, "re-place every open thread on the current code: repin the ones "
            "whose code is unchanged, list the ones whose code changed or is gone")
    p.add_argument("--dry-run", action="store_true", help="report what it would repin; write nothing")
    p = add("discard", cmd_discard, "resolve a thread as discarded (no longer applies)")
    p.add_argument("thread")
    body(p, "optional reason, or - for stdin")
    add("check", cmd_check, "lint thread files (exit 1 on problems)")
    p = add("restore", cmd_restore, "copy a review back from the archive")
    p.add_argument("key", help="review key (branch with / as __)")
    p.add_argument("--overwrite", action="store_true", help="replace threads that exist")
    return ap


def main(argv=None):
    ap = build_parser()
    args = ap.parse_args(argv)
    for k, d in (("json", False), ("wt", None), ("as_", None), ("base", None)):
        if not hasattr(args, k):
            setattr(args, k, d)
    try:
        base = gitx.using_base(args.base)
    except ValueError as e:
        ap.error(f"--base: {e}")  # exits 2
    try:
        with base:
            return args.fn(args) or 0
    except (CliError, store.StoreError, gitx.GitError) as e:
        if args.json:
            print(json.dumps({"error": str(e)}))
        print(f"deck: {e}", file=sys.stderr)
        return 1
    except BrokenPipeError:
        return 0
