---
name: contract
description: Work out the rules a mechanism promises its callers and relies on, and test the ones that matter. Use for "what can I rely on", "what must I not break", "what are the rules/invariants/guarantees of X" before extending or reusing a mechanism. Not for checking a diff that already exists (that's blast-radius).
---

# Contract

List what a mechanism guarantees and what it assumes, and find out which
of those rules the code actually enforces.

The dangerous rules are the unwritten ones: held only because every
current caller happens to obey them. Those are what a new feature breaks.

Before you start, read `../../references/how-sure.md` and
`../../references/project.md` (relative to this skill's base directory)
and follow them.

## Steps

1. **Bound the mechanism.** Name its public surface: the functions,
   endpoints, models or events callers use. Say what's inside and out.
2. **Collect the promises** it makes to callers. Look for ordering,
   uniqueness, idempotency, atomicity, permission checks, what can be
   null or empty, error and retry behaviour, limits and timing.
3. **Collect what it relies on** from callers and the environment: called
   in a transaction, input validated upstream, one process or one
   writer, a cache invalidated elsewhere, a flag set, a clock, an order of
   calls.
4. **Find where each rule is enforced.** Types, DB constraints and
   indexes, asserts, validation, locks, tests. Cite file:line. If nothing
   enforces it, read the callers and write **held by convention**.
5. **Try to break the load-bearing ones.** Pick the two or three rules a
   new feature is most likely to violate. For each, write a script or
   test that violates it on purpose and run it. Does the code stop you,
   or does it corrupt quietly?

## What to hand back

Use these headings, in this order.

- **The mechanism.** Its surface, in a sentence or two.
- **Promises.** Table: rule, enforced where (file:line or "convention"),
  how sure.
- **Relies on.** Same table, for its assumptions.
- **Held by convention only.** The rules nothing enforces, and what
  happens when they're broken. This is the section that matters most.
- **What I ran.** For each rule you tried to break: the script, output,
  and whether the code stopped it.
