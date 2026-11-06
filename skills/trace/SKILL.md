---
name: trace
description: Trace what really happens when one concrete input runs through the code, hop by hop with file:line, and prove the path by running it. Use for "how does X work", "walk me through what happens when", "trace this request/job/event", when you need to understand a mechanism before changing it. Not for explaining a snippet you can read at a glance.
---

# Trace

Follow one real input from where it enters the code to its effect, and
prove that's the path it actually takes.

A plausible path is the failure mode. Code read top-down tells you what
could run; dispatch tables, middleware, decorators, signals, DI, config
and queues decide what does. So trace a case and run it.

Before you start, read `../../references/how-sure.md` and
`../../references/project.md` (relative to this skill's base directory)
and follow them.

## Steps

1. **Pick one concrete input.** A specific request, job, event, CLI call
   or user action, with real values. If the user named a mechanism, not a
   case, pick the most common case and say so. "In general" is not an
   input.
2. **Find the entry.** Route table, handler registration, consumer,
   scheduler, CLI parser. Cite it.
3. **Walk the hops to the effect.** The effect is what changes outside the
   process: a DB write, a response, a message sent, a file, a cache entry.
   At each hop record the file:line, what it decides, and the shape of the
   data at that point. Follow what a symbol search misses: string-keyed
   dispatch, framework hooks, middleware order, async handoffs, DB
   triggers, another service or language reading the same bytes.
4. **Note the branches not taken.** At each real decision point, one line
   on what a different input would do. Don't trace them.
5. **Prove the path.** Run the input: an existing test that exercises it,
   a small script, or a temporary log line or breakpoint at the hops you
   are least sure of. The strongest proof is output showing the hops fire
   in the order you claimed.

## What to hand back

Use these headings, in this order.

- **The input.** The exact case traced, and why this one.
- **The path.** Numbered hops: file:line, what it does, data shape. Mark
  any hop that only reached step 2 of how-sure.
- **Where it isn't obvious.** The hops grep wouldn't find, and anything
  that surprised you.
- **What I ran.** Command and output. Label the path **Proven (step N)**
  or **Unproven (step N)**.
- **Open ends.** Branches and questions worth a separate trace.
