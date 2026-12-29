---
name: deck
description: "Shows a branch, commit, file or page to the user in Deck, and keeps the project's overview, brief, reasons and decisions current. Use to catch up on a branch or project, after substantial work, to start a project or sort notes dropped into project/, to record or change a decision, to add to repo knowledge, to explain why a workaround exists or whether it can go, when merging or removing a branch, or restacking commits with their reasons, or to show proof that a change works with before/after pictures, output or a recording."
---

# Deck

Deck shows the user your work. They read and comment there, and ask for things
in the terminal. Use `deck` on PATH or this plugin's `../../bin/deck`, inside
the intended worktree. **Start with `deck`**: it prints all that is known
about the branch and what is left to do. `deck VERB --help` explains the rest.

## What is where

| The user sees | You change it with | You link to it with |
|---|---|---|
| **Branch**: overview, then the timeline of commits | `deck context --set` | `deck open` |
| **Change**: why a commit exists, and its files | `deck note SHA 'Why'` | `deck open --commit SHA` |
| **Code**: the diff, with their comments | the code | `deck open --code src/a.js#name` |
| **Threads**: their questions beside the code | `v:review` | the code they are on |
| **Artifacts**: brief, decisions, proofs, other pages | files in `project/materials/` | `deck open --artifact NAME` |
| **Knowledge**: lessons for the whole repo | files in `knowledge/` | in Artifacts |

`deck open` starts Deck if needed and prints the link. End with one the user
can reach, at the level that answers them.

## Rules

- **Short and sweet.** The overview is what someone must know in 30 seconds.
  Rewrite it after substantial work and cut what the reader wouldn't miss.
  When something needs more words, write a page and point `attention` at it.
- **Plain words**, for someone who hasn't seen the code.
- **One home for each fact.** Replace what changed, don't add to it.
- **A decision** goes in the brief's `design.md`, or in the overview's `keep`
  if there is no brief, with its reason and what was rejected. Nowhere else,
  even if the repo has an older decisions folder. Leave old notes untouched.
- **Proof beats a claim.** When you ran something that shows a change works,
  save it as a [proof](references/proof.md) and link it from the addition.
- **To catch someone up**, say where it stands, what needs them and what is
  next, in under 150 words. Offer the rest as a link.
- **To explain why**, find the commit that introduced it and read `deck note SHA`.
  Say if the reason still holds, what you only infer, and the smallest test
  before removing it. Change nothing.
- **The user clicks links.** Never give them commands, on a page or in a reply.
- **Everyone with the address can read Deck.** Keep private things out.
- Nothing here permits committing, merging, removing or publishing.

## Read first when it applies

- [Pages](references/pages.md): before writing or updating any page.
- [Proof](references/proof.md): before showing that something works.
- [Knowledge](references/knowledge.md): before adding a lesson.
- [Moving work](references/moving.md): before merging, removing a worktree or
  rewriting commits.
