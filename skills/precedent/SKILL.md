---
name: precedent
description: Find how this codebase already solves the kind of thing you're about to build, check the examples are alive and current, and pick the one to copy. Use for "is there an existing pattern for", "how do we usually do X here", "has someone built something like this already". Looks only inside the repo; for how others outside solved it, use prior-art.
---

# Precedent

Find the existing code that a new feature should look like, and make sure
it's an example worth copying.

The trap is copying the first match: often the oldest, a deprecated
one, or the odd one out that the team is migrating away from.

Before you start, read `../../references/how-sure.md` and
`../../references/project.md` (relative to this skill's base directory)
and follow them.

## Steps

1. **Name the kind of thing.** Describe the feature by its shape, not
   its domain: "a background job with retries", "an admin-only setting
   synced to the client", "a paginated list endpoint with filters".
2. **Search by shape.** The framework hooks, base classes, decorators,
   config keys and file layout that kind of thing uses, under every
   naming convention the repo has. Not by the new feature's name.
3. **Check each candidate.** For each of the best two to four:
   - **Live?** Something calls it, no deprecation, not behind a dead flag.
   - **Current?** When it was last touched (`git log -1 --format=%cs --`),
     and whether newer examples of the same kind do it differently. A
     migration in progress is a finding.
   - **Same kind?** It solves the same problem, not a lookalike.
4. **Pick one to follow.** Say why. List where the others differ and
   which differences the new feature has to choose between.
5. **If there's no precedent,** say so plainly with what you searched.
   That's a finding: the feature sets the pattern.

## What to hand back

Use these headings, in this order.

- **The kind of thing.** One line.
- **Examples.** Table: where (file:line), last touched, live, current,
  notes.
- **Follow this one.** The pick and why.
- **Differences that matter.** The choices the examples disagree on.
- **Searched.** What you searched for, so a miss can be judged.
