"""vr command line (DESIGN §3.6). Standard library only.

Write verbs go straight through store.Store.apply (no HTTP), so they work
while the server is down. `serve` runs the server in the foreground; `open`
starts it in the background and prints the URL.
"""
import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.parse

from . import anchor, gitx, pin, store

DEFAULT_PORT = 4800
DEFAULT_HOST = "0.0.0.0"
CONTEXT_NOW = 10
PLUGIN_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class CliError(Exception):
    pass


# --- environment -------------------------------------------------------------

def state_dir():
    """$VR_STATE_DIR or ~/.local/state/vr (pidfile and serve.log)."""
    return os.path.abspath(os.environ.get("VR_STATE_DIR") or os.path.expanduser("~/.local/state/vr"))


def pidfile_path():
    return os.path.join(state_dir(), "serve.pid")


def log_path():
    return os.path.join(state_dir(), "serve.log")


def default_port():
    try:
        return int(os.environ.get("VR_PORT") or DEFAULT_PORT)
    except ValueError:
        raise CliError(f"VR_PORT is not a number: {os.environ['VR_PORT']!r}")


def default_author():
    """claude when $CLAUDECODE=1, else user (--as overrides)."""
    return "claude" if os.environ.get("CLAUDECODE") == "1" else "user"


def resolve_wt(path=None):
    """Worktree root: path given, else the git worktree containing cwd."""
    c = os.path.abspath(os.path.expanduser(path or os.getcwd()))
    if not os.path.isdir(c):
        raise CliError(f"{c} is not a directory")
    try:
        return gitx.toplevel(c)
    except gitx.GitError:
        hint = "" if path else "; cd into one or pass --wt PATH"
        raise CliError(f"{c} is not inside a git worktree{hint}") from None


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
        {"pid": pid, "port": port, "host": host, "repo": repo, "started": store.now_iso()}) + "\n")


def serve_repo(wt=None):
    """The repo a server started from this environment serves: $VR_REPO,
    else the repo of wt (default: the worktree containing cwd)."""
    env = os.environ.get("VR_REPO")
    return os.path.realpath(env) if env else repo_of(resolve_wt(wt))


def repo_of(wt):
    """Main worktree of the repo wt belongs to (what the server's VR_REPO must be)."""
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


def page_url(port, wt=None, base=None):
    u = f"http://localhost:{port}/"
    q = [f"{k}={urllib.parse.quote(v, safe='/')}" for k, v in (("wt", wt), ("base", base)) if v]
    return u + ("?" + "&".join(q) if q else "")


def _serve_argv(host, port):
    """Command that runs the server in the background (patched in tests)."""
    return ["nohup", sys.executable, "-m", "vr", "serve", "--host", host, "--port", str(port)]


def _log_tail(n=15):
    try:
        with open(log_path(), errors="replace") as f:
            return "".join(f.readlines()[-n:])
    except OSError:
        return ""


def start_background(host, port, wait=10.0, repo=None, home=None):
    """Start the server with nohup; returns its pidfile info once the port
    accepts. home is the worktree it is started for (VR_HOME): the page
    falls back to it when its URL names no worktree, or one that is gone."""
    os.makedirs(state_dir(), exist_ok=True)
    env = dict(os.environ)
    if repo:
        env["VR_REPO"] = repo
    if home:
        env["VR_HOME"] = home
    # The daemon runs from ~: a relative path in the caller's env would
    # resolve there, not where the caller meant.
    for k in ("VR_STATE_DIR", "VR_ARCHIVE_DIR", "VR_REPO"):
        if env.get(k):
            env[k] = os.path.abspath(env[k])
    env["PYTHONPATH"] = PLUGIN_ROOT + (os.pathsep + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
    with open(log_path(), "ab") as log:
        log.write(f"--- vr serve {host}:{port} started {store.now_iso()}\n".encode())
        log.flush()
        p = subprocess.Popen(_serve_argv(host, port), stdin=subprocess.DEVNULL, stdout=log,
                             stderr=subprocess.STDOUT, env=env, cwd=os.path.expanduser("~"),
                             start_new_session=True)
    write_pidfile(p.pid, port, host, repo)
    deadline = time.monotonic() + wait
    while time.monotonic() < deadline:
        if p.poll() is not None:
            remove_pidfile(p.pid)
            raise CliError(f"vr serve exited with code {p.returncode}; {log_path()}:\n{_log_tail()}")
        if port_open(port):
            return read_pidfile() or {"pid": p.pid, "port": port, "host": host, "repo": repo}
        time.sleep(0.1)
    raise CliError(f"vr serve (pid {p.pid}) did not open port {port} within {wait:.0f}s; "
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
    ln = th.get("lines") or []
    rng = f"{ln[0]}-{ln[-1]}" if len(ln) == 2 and ln[0] != ln[1] else (str(ln[0]) if ln else "?")
    side = " (old)" if th.get("side") == "old" else ""
    return f"{th.get('path')}:{rng}{side}"


def format_row(th):
    if th.get("broken"):
        return f"{th['id']}  BROKEN  {th.get('file')}: {th.get('error')}"
    flags = []
    if th.get("sent"):
        flags.append("sent")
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
    """The thread file as text, for `vr show`. A NUL (the
    display copy of a binary snippet, from before vr knew binary files)
    becomes U+FFFD: a terminal mangles it and argv cannot carry it."""
    with open(th["file"], encoding="utf-8", errors="replace") as f:
        return f.read().rstrip("\n").replace("\0", "\ufffd")


def now_view(wt, th, live=None):
    """Anchor state and current code (resolved range +-10 lines) for a
    thread, against live (pin.live_targets, computed when not given)."""
    live = live or pin.live_targets(wt)
    side = th.get("side", "new")
    target, label = (live["old"], "merge-base") if side == "old" else (live["new"], "worktree")
    res = anchor.resolve(wt, th, target)
    out = {"state": res["state"], "path": res["path"], "side": side,
           "lines": res["lines"], "was": th.get("lines"), "target": label,
           "target_sha": res.get("target"), "binary": bool(res.get("binary")),
           "file_exists": True, "code": None, "suggested_commit": None}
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
    if now.get("binary"):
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


def _session_op(author):
    sid = os.environ.get("CLAUDE_CODE_SESSION_ID")
    return {"claude_session": sid} if author == "claude" and sid else {}


def _author(args):
    return args.as_ or default_author()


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
    if args.sent:
        rows = [t for t in rows if t.get("sent")]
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
    """One line of `vr sync` text for item x of bucket b."""
    if b == "failed":
        return f"failed   {x['id']} {x['error']}"
    if b == "broken":
        return f"broken   {x['id']} {x['error']}"
    tail = f"[{x['intent']}] {x['title']}"
    loc = f"{x['path']}:{x['was']}"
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
        print(f"vr: {e}", file=sys.stderr)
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
    with st.lock():
        if op.get("kind") == "discarded":
            why = pin.why_not_discard(st.wt, st.get(op["thread"]))
            if why:
                raise CliError(why)
        return st.apply(op, author)


def cmd_comment(args):
    st = _store(args)
    path = rel_path(st.wt, args.path)
    lines = parse_lines(args.lines)
    body = read_body(args.body, True)
    try:
        anc = anchor.capture(st.wt, path, lines, side=args.side)
    except ValueError as e:
        raise CliError(str(e))
    author = _author(args)
    th = st.apply({"op": "create", "anchor": anc, "body": body, **_session_op(author)}, author)
    return _write_result(args, th, "created")


def cmd_reply(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = read_body(args.body, True)
    author = _author(args)
    th = st.apply({"op": "comment", "thread": tid, "body": body, **_session_op(author)}, author)
    return _write_result(args, th, "replied")


def cmd_resolve(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = read_body(args.body, False)
    author = _author(args)
    op = {"op": "resolve", "thread": tid, "kind": args.kind, "commit": args.commit,
          "body": body, **_session_op(author)}
    th = _resolve(st, op, author)
    return _write_result(args, th, "resolved")


def cmd_reopen(args):
    st = _store(args)
    tid = norm_tid(args.thread)
    _require(st, tid)
    body = read_body(args.body, False)
    author = _author(args)
    th = st.apply({"op": "reopen", "thread": tid, "body": body, **_session_op(author)}, author)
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
    if not os.path.isdir(os.path.join(st.archive_dir, "threads")):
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
             "vr serve is not running")
        return 1
    url = page_url(info["port"])
    emit(args, dict(info, running=True, url=url, log=log_path()),
         f"vr serve running: pid {info['pid']}, port {info['port']}, since {info.get('started')}\n"
         f"{url}\nlog: {log_path()}")
    return 0


def cmd_stop(args):
    pid = stop_server()
    emit(args, {"stopped": pid is not None, "pid": pid},
         f"stopped vr serve (pid {pid})" if pid else "vr serve is not running")
    return 0


def cmd_artifact(args):
    from .artifacts import MAX_SIZE, PREFIX, save
    from .templates import KINDS, render
    if args.commit and not args.name:
        raise CliError("--commit needs an output name")
    if not args.kind:
        rows = [{"kind": key, "label": t.label, "skill": t.skill,
                 "input": "JSON" if t.block else "Markdown"} for key, t in KINDS.items()]
        lines = [f"{r['kind']:<13} {r['input']:<9} {r['label']}" for r in rows]
        emit(args, rows, "\n".join(lines + ["", "vr artifact KIND for an example. Save with vr artifact KIND NAME < input"]))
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
        raise CliError(f"Read an example with vr artifact {args.kind}, then pass content on stdin")
    raw = sys.stdin.read(MAX_SIZE + 1)
    if len(raw) > MAX_SIZE:
        raise CliError("Artifact input exceeds 4 MiB")
    try:
        content = json.loads(raw) if template.block else raw
        save(wt, name, render(args.kind, content, sha))
    except (ValueError, OSError, RecursionError) as e:
        raise CliError(f"Cannot save {args.kind}: {e}") from e
    result = {"wt": wt, "path": PREFIX + name, "name": name, "commit": sha}
    server = running()
    if server and server.get("repo") == repo_of(wt):
        result["url"] = page_url(server["port"], wt, args.base) + "#artifact=" + urllib.parse.quote(name, safe="")
    emit(args, result, result.get("url", result["path"]))


def cmd_context(args):
    from .context import context
    wt = resolve_wt(args.wt)
    try:
        text = context(wt, init=args.init)
    except OSError as e:
        raise CliError(str(e)) from e
    emit(args, {"text": text}, text or ("project/CONTEXT.md" if args.init else ""))


def cmd_open(args):
    wt = resolve_wt(args.worktree or args.wt)
    if args.artifact is not None:
        from .artifacts import artifacts
        try:
            artifacts(wt, args.artifact)
        except FileNotFoundError as e:
            raise CliError(str(e)) from e
    port = args.port or default_port()
    repo = repo_of(wt)
    info = running()
    started = False
    if info is None:
        info = start_background(args.host, port, repo=repo, home=wt)
        started = True
    elif info.get("repo") and os.path.realpath(info["repo"]) != repo:
        # The server only serves worktrees of one repo; its URL would 400.
        raise CliError(f"vr serve (pid {info['pid']}, port {info['port']}) serves {info['repo']}, "
                       f"not {repo}; `vr stop` it first, or start a second server with its own "
                       f"state dir: VR_STATE_DIR=<dir> vr open {wt} --port <other port>")
    url = page_url(info["port"], wt, args.base)
    if args.artifact:
        url += "#artifact=" + urllib.parse.quote(args.artifact, safe="")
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
        raise CliError(f"vr serve is already running (pid {info['pid']}, port {info['port']}); "
                       "use `vr stop` first")
    repo = serve_repo(getattr(args, "wt", None))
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
                   help="diff base (default: $VR_BASE, else the remote's default branch); "
                        "open puts it in the page URL")
    p.add_argument("--as", dest="as_", choices=("user", "claude"), default=argparse.SUPPRESS,
                   help="author of writes (default: claude when $CLAUDECODE=1, else user)")
    return p


def build_parser():
    common = _common()
    ap = argparse.ArgumentParser(prog="vr", parents=[common],
                                 description="Local branch review: threads on a worktree's diff.")
    sub = ap.add_subparsers(dest="verb", metavar="VERB")
    sub.required = True

    def add(name, fn, help_):
        p = sub.add_parser(name, parents=[common], help=help_, description=help_)
        p.set_defaults(fn=fn)
        return p

    def body(p, help_="comment text, or - to read stdin"):
        p.add_argument("--body", metavar="TEXT|-", help=help_)

    from .templates import KINDS
    p = add("artifact", cmd_artifact, "list Deck kinds, print an example, or save a new artifact from stdin")
    p.add_argument("kind", nargs="?", choices=KINDS)
    p.add_argument("name", nargs="?", help="new filename in project/materials/ (extension optional)")
    p.add_argument("--commit", metavar="REF", help="label this snapshot with a resolved Git commit")
    p = add("context", cmd_context, "read project/CONTEXT.md in this worktree")
    p.add_argument("--init", action="store_true", help="prepare local ignores and create the file if missing")
    p = add("open", cmd_open, "start the server if needed and print the page URL")
    p.add_argument("--artifact", metavar="NAME", help="open a local .md or .html file in project/materials/")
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
    p.add_argument("--sent", action="store_true", help="threads sent to Claude, unanswered")
    p.add_argument("--mine", action="store_true", help="threads waiting on --as (default author)")
    p.add_argument("--all-worktrees", action="store_true",
                   help="also list matching threads of every worktree of the repo (JSON: worktrees[])")
    p = add("show", cmd_show, "print a thread file")
    p.add_argument("thread")
    p.add_argument("--now", action="store_true", help="add the anchor state and current code")

    p = add("comment", cmd_comment, "open a thread on a line range")
    p.add_argument("--path", required=True)
    p.add_argument("--lines", required=True, metavar="N[-M]")
    p.add_argument("--side", choices=("new", "old"), default="new")
    body(p)
    p = add("reply", cmd_reply, "append a comment to a thread")
    p.add_argument("thread")
    body(p)
    p = add("resolve", cmd_resolve, "resolve a thread")
    p.add_argument("thread")
    p.add_argument("--kind", choices=store.RES_KINDS, default="manual")
    p.add_argument("--commit", metavar="SHA|worktree")
    body(p, "optional closing comment, or - for stdin")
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
        print(f"vr: {e}", file=sys.stderr)
        return 1
    except BrokenPipeError:
        return 0
