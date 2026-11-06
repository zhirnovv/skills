---
name: prior-art
description: Research how real systems outside this codebase solved the problem behind a feature you're about to build, from primary sources, and bring back distinct approaches, including one from another field, checked against this codebase. Use for "how do others do X", "prior art for", "best practices for building X", "is there a better way to build this". Not for general research or reports unrelated to building something here.
---

# Prior art

Find how other real systems solved the problem behind this feature, and
bring back approaches that differ, not one consensus.

Asked plainly, web research returns the top of the search results:
listicles and SEO posts repeating each other, often years stale. That
makes for dull, wrong designs. Go to primary sources, and go wide.

Before you start, read `../../references/project.md` (relative to this
skill's base directory) and follow it.

You need web search or fetch tools. Without them, say so and stop;
don't present recall as research. Offer what you remember, labelled as
memory.

## Steps

1. **State the problem, not the solution.** One line, stripped of this
   codebase's names: "keep a draft in sync across tabs without losing
   keystrokes", not "add autosave to the editor". Note the constraints
   that matter: scale, consistency, offline, latency, team size. Read
   the code first if you need to (the project folder's notes, if any).
2. **Go wide.** Find 3–5 real systems that solved it in clearly
   different ways: open-source projects, well-known products, standards
   and RFCs, engineering blogs from teams that run it. Run independent
   angles in parallel subagents when the search is broad.
3. **One from another field.** At least one approach from a domain that
   isn't yours: how games, databases, editors, networking, finance or
   operating systems handle the same shape of problem. This is where the
   ideas you wouldn't have had come from.
4. **Check each source.** Get each finding as far down this list as is
   cheap, and label it:
   1. A post or answer said so.
   2. The project's own docs or design doc say so.
   3. You read the source code, spec or RFC.
   4. You confirmed it's current: dated, versioned, still how they do it.
5. **Find where it failed.** For each approach, a postmortem, an issue
   thread, a reversed decision or a known limit. An approach with only
   success stories hasn't been looked at hard enough.
6. **Fit it to this codebase.** For each approach, what it would take
   here, and which existing rules or patterns it would break. Read the
   relevant code to say so; don't guess.

## What to hand back

Use these headings, in this order.

- **The problem.** The one-line statement and its constraints.
- **Approaches.** For each: who does it (with links), how it works, the
  tradeoff, where it failed, and how sure (step N).
- **From another field.** The cross-domain idea, and what it would look
  like here.
- **Fit here.** Table: approach, cost here, what it breaks, verdict.
- **Worth deciding.** The open questions this raises, phrased as
  decisions to make.
