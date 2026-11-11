---
name: project
description: Start, promote or tidy a project folder (project/ in the repo) and turn dropped-in material into linked notes. Use for "start a project for X", "this fix is getting big, make it a project", "sort the inbox", "process what I dropped in project/", "what's in this project". Not for a quick fix that needs no notes.
---

# Project

A project is `project/` at the repo root, with `README.md` in it. Read
`../../references/kb.md` (relative to this skill's base directory) first:
it has the layout, link keys and the `v-kb` commands.

## Start a project

1. Run `v-kb index`. If a project is already on, say so and show the
   index; don't start another.
2. Run `v-kb start "<goal in one line>"`. It writes `README.md` and adds
   `project/` to `.gitignore`.
3. Fill `README.md`: the goal, what's in and out of scope if known, and an
   `## Open ideas` list. Keep it short; it's the page someone reads first.

**Promoting a fix that grew**: do the same, writing the goal from the
conversation so far. List the decisions already made in your reply, not
in README, and offer to record them (see `v:decide`); once recorded,
README may link them as `[[D-NNN]]`. If the user declines, keep them in
README under `## Open ideas` as settled but unrecorded. Don't add
trailers to commits already made.

## Process the inbox

Anything in `project/` outside the layout belongs in `project/inbox/`:
move it there first (`mv`). Then, for each unprocessed inbox file that
`v-kb index` lists:

1. Read it. Images: look at them.
2. Reword it into the right place, in your own clear words, linking back
   to the file. In `README.md` that's `[[inbox/<file>]]` on the line it
   produced; a note made with `v-kb new` gets `--set based-on=inbox/<file>`.
   - goals and requests → `README.md`
   - findings and links the file already contains → `v-kb new research ...`
   - ideas → a line under `## Open ideas` in `README.md`, with
     `[[inbox/<file>]]`
   - sketches and mockup images → mention them where they matter (README
     or a spec) with `[[inbox/<file>]]`
3. Never edit or delete inbox files. They are the originals.

Processing rewords what the files say; it doesn't investigate. Don't
check their claims against the code or run anything: name that as a next
step (a research skill such as `v:trace`) for the user to choose.
Nothing becomes a decision while processing either: ideas and requests are
inputs, and decisions come out of a grill or `v:decide`.

When one file mixes kinds, split it across several notes. When you can't
tell what something means, put it under `## Open ideas` as a question
rather than guess.

## Report

End with `v-kb index` and one line per note you created or changed.
