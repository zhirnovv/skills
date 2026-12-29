// Thin fetch wrapper. Every non-GET request carries the X-Deck CSRF header.
// Failures are ApiError(status, message, data): status 0 when the server
// could not be reached, message always one plain line, data the error
// body's other fields (server.ApiError's data).
//
// A request body over the server's limit (server.MAX_BODY) is refused here,
// before it is sent, as the server would: ApiError 413.
//
// A 410 (the worktree was deleted on disk) from any request goes to the
// onGone hook (data.js sets it). A GET with {latest: key} is answered
// only while it is the newest request of that key and no resetEpoch()
// (a view reset) came since. A stale answer, and a 410 handed to onGone,
// reject with an ApiError marked `quiet`: the loader just drops it.

const MAX_BODY = 1024 * 1024;

export class ApiError extends Error {
  constructor(status, msg, data) {
    super(msg);
    this.status = status;
    this.data = data || {};
  }
}

// Parameters every request carries (data.js: the view's baseRef); a
// request's own params win.
let common = () => ({});
export function setCommonParams(fn) {
  common = fn;
}

function qs(params) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...common(), ...params })) {
    if (v != null && v !== '') u.set(k, v);
  }
  const s = u.toString();
  return s ? '?' + s : '';
}

// An error body as one readable line: the server's JSON {error}, else the
// HTTP status (a proxy's HTML error page is markup, not a message).
async function handle(res) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    let msg = data && data.error;
    if (!msg) {
      const plain = !/^\s*</.test(text) && text.trim();
      msg = plain && plain.length <= 200 ? plain : `HTTP ${res.status}${res.statusText ? ' ' + res.statusText : ''}`;
    }
    throw new ApiError(res.status, msg, data && typeof data === 'object' ? data : null);
  }
  if (text && data == null) throw new ApiError(res.status, 'the Deck server sent an unreadable reply');
  return data;
}

// A request with no full answer after this long is given up: a hung
// server (stopped, deadlocked) would otherwise leave it pending for ever.
const REQUEST_TIMEOUT_MS = 20000;

let onGone = null;
export function setOnGone(fn) {
  onGone = fn;
}

let epoch = 0;
const newest = new Map(); // latest key -> token of its newest request
export function resetEpoch() {
  epoch++;
  for (const { ctl } of newest.values()) ctl.abort();
}

const quiet = (e) => Object.assign(e, { quiet: true });

// fetch() rejects (a TypeError) only when no response came back at all,
// and so does reading the body when the timeout aborts it: status 0,
// worded the same for every request.
async function send(url, init, latest) {
  const ctl = new AbortController();
  const e0 = epoch, tok = { ctl };
  if (latest) {
    newest.get(latest)?.ctl.abort(); // its answer would be dropped
    newest.set(latest, tok);
  }
  const stale = () => !!latest && (e0 !== epoch || newest.get(latest) !== tok);
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await handle(await fetch(url, { ...init, signal: ctl.signal }));
  } catch (e) {
    const err = e instanceof ApiError ? e : new ApiError(0, ctl.signal.aborted
      ? `the Deck server is not answering (no reply in ${REQUEST_TIMEOUT_MS / 1000} s)`
      : 'the Deck server is not reachable');
    if (stale()) throw quiet(err);
    if (err.status === 410 && e0 === epoch && onGone) {
      onGone(err.message);
      quiet(err);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (newest.get(latest) === tok) tok.ctl = { abort() {} }; // done
  }
  if (stale()) throw quiet(new ApiError(0, 'superseded'));
  return res;
}

export function get(path, params, { latest } = {}) {
  return send(path + qs(params), { headers: { Accept: 'application/json' } }, latest);
}

export async function post(path, body, params) {
  const json = JSON.stringify(body || {});
  if (new Blob([json]).size > MAX_BODY) throw new ApiError(413, 'request too large (limit 1 MB)', { limit: MAX_BODY });
  return send(path + qs(params), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Deck': '1' },
    body: json,
  });
}
