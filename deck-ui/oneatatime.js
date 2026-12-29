// How live data loads: one request at a time. A call made while one runs
// may be about something newer, so it doesn't take that answer; all such
// calls share the one load that starts next (merge joins their arguments).
// However often something changes, every load that starts also finishes.
export function oneAtATime(load, merge = (a, b) => b) {
  let now = null, next = null;
  function start(args) {
    const p = now = Promise.resolve(load(args)).finally(() => {
      if (now !== p) return; // reset since
      now = null;
      const n = next;
      next = null;
      if (n) start(n.args).then(n.ok, n.fail);
    });
    return p;
  }
  const run = (args) => {
    if (!now) return start(args);
    if (next) {
      next.args = merge(next.args, args);
    } else {
      next = { args };
      next.p = new Promise((ok, fail) => Object.assign(next, { ok, fail }));
    }
    return next.p;
  };
  // The view is gone: nothing waits for its load any more.
  run.reset = () => {
    if (next) next.ok();
    now = next = null;
  };
  return run;
}
