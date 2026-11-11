---
name: knowledge
description: Write or update the repo's shared knowledge notes (knowledge/): a lasting fact or preference about this codebase or how the team works on it, checked against existing notes so it isn't a duplicate or a narrow copy of a general rule. Use for "remember this for the repo", "add to knowledge", "is this worth keeping", "anything here worth keeping as knowledge". Not for personal preferences across all repos (Claude's memory) or one project's decisions (v:decide).
---

# Knowledge

Knowledge notes tell the next person or agent something true about this
repo that they'd otherwise relearn the hard way. They are context, not
rules. Read `../../references/kb.md` (relative to this skill's base
directory) for the format and commands.

## What's worth a note

Worth it: a trap in this codebase, a convention that isn't visible from
one file, a preference the team holds and why, a fact that took real
digging to establish.

Not worth it: anything the code or `git log` already says plainly, one
project's choices (those are decisions), personal preferences that apply
to every repo (those go in Claude's memory or the user's CLAUDE.md), and
anything you'd only phrase as "always" or "never" without a reason.

## Check what exists first

Run `v-kb find` with one or two key words at a time, two or three
different phrasings, and read the closest notes with `v-kb show` (it also
shows what links to a note and whether its code changed since).

- An existing note already covers it: offer nothing, or offer to add this
  case to that note. If the user asked for this note, don't ask again:
  add the case to that note and say which note you widened.
- An existing note is a narrow case of the candidate: offer to widen that
  note instead of adding a new one.
- A note in `project/frozen/` matches: it was rejected before. Show it
  and its reason in the offer.

Prefer one general note over several specific ones.

## Writing the note

- Name: kebab-case, saying the point (`ask-before-postgres-triggers`, not
  `postgres-notes`).
- `description`: one line in the words someone would search for.
- Body: the point in a sentence or two, `## Why` with the evidence or the
  incident, `## When it doesn't apply`. That last section is what stops a
  note from turning into a rule that lowers quality; always fill it.
- `code:` the paths the note is about, so `v-kb stale` can flag it when
  they change.
- `based-on:` other knowledge only. Never link into `project/`.

```sh
v-kb new knowledge "One-line description" --slug the-point \
  --set code=app/models/audit.py --body - <<'EOF'
...
EOF
```

The first knowledge note also adds a short block to `CLAUDE.md` (see
`kb.md`). Mention it to the user when that happens.

Changing a note: edit it in place. Its git history is its log. When
widening, put a new case or incident under `## Why` (describe it; don't
cite a SHA), a new exception under `## When it doesn't apply`, and widen
the first sentence if the scope grew. Commit a note change like any small
change, on the current branch, saying which note changed.

## Offering

When knowledge is proposed rather than asked for, offer each candidate as
one line the user can accept, edit or reject: the name, the description,
and whether it's new or widens an existing note. Write nothing until
accepted.

A rejected offer, inside a project, goes to `project/frozen/` so it isn't
proposed again unless something new refers to it:
`v-kb new frozen "<description>" --set reason="<why rejected>"`.
Outside a project, drop it.
