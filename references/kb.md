# Knowledge and project notes

Two folders of markdown at the repo root, read and written through the
`v-kb` command (on PATH wherever the v plugin loads; `v-kb help` lists
everything). Both appear only when something is first written. The first
knowledge note also appends a short marked block to the repo's `CLAUDE.md`
(or `AGENTS.md`), creating it if needed, so other sessions look in
`knowledge/`; tell the user, and commit it with the note.

```
knowledge/              committed; the repo's lasting knowledge
  <kebab-name>.md       one fact or preference per note; the name is its ID
project/                gitignored; the one project on this checkout
  README.md             goal and open ideas; it existing means a project is on
  inbox/                anything dropped in; never deleted or edited
  research/             intel from research skills
  decisions/D-NNN-<slug>.md
  specs/  mockups/  journal/YYYY-MM-DD.md
  frozen/               knowledge offers that were rejected
```

## Links

Frontmatter keys, each pointing one way: from a note to what it rests on.
Values are IDs: a knowledge name, `D-007`, or a project path such as
`research/trace-auth` or `inbox/kickoff.txt`. `[[wikilinks]]` in the body
count as mentions.

| Key | From → to |
|-----|-----------|
| `based-on` | any note → what it rests on (research, knowledge, inbox files, decisions) |
| `supersedes` | decision → the older decision it replaces |
| `implements` | spec → decision |
| `code` | knowledge → repo paths it describes |

Never write the reverse. Backlinks, "superseded by", "inbox file
processed" and "stale" are computed by `v-kb`. Knowledge never links into
`project/`: it outlives the project.

## Note shapes

- **Knowledge**: `description:` (one line a searcher would match),
  optional `based-on`, `code`. Body: the point in a sentence or two, then
  `## Why`, then `## When it doesn't apply`.
- **Decision**: `title` (what was decided), `date`, optional `based-on`,
  `supersedes`. No status field. Body: `## Decision`, `## Why`,
  `## Options rejected`. Never edited after the fact; a change of course is
  a new decision that supersedes it.
- **Research**: `title`, `date`, `based-on`, and for notes about existing
  code `checked: <date> @ <short sha>` (the commit the facts were checked
  at).
- **Spec**: `title`, `implements`.

## Commands

| Command | Use |
|---------|-----|
| `v-kb index` | Start here: every note, one line each, unprocessed inbox files |
| `v-kb find WORDS` | Before writing anything new; notes with every word, else the closest partial matches |
| `v-kb show ID` | A note with its links, backlinks and status |
| `v-kb trace ID` | Everything a note rests on, to the roots |
| `v-kb new KIND TITLE --set k=v --body -` | The only way to create a note; allocates `D-NNN` |
| `v-kb start GOAL` | Start a project |
| `v-kb commits D-NNN` | Commits carrying `Decision: D-NNN` |
| `v-kb stale`, `v-kb check` | Warnings only; nothing is blocked |

`new` fills in `title` (or `description`) and `date`. Link keys and
`code` take several values as `--set based-on=research/x,inbox/y.txt` or
a repeated `--set`; no brackets. Other values are kept whole, commas and
all.

Edit existing notes with your normal file tools. A knowledge note flagged
by `stale` needs a look, not a fix: if it still holds, say so in the note
(widen it or add the case) and commit; the flag counts commits since the
note was last edited.

## Commit trailers

On a project branch, a commit that carries out a decision gets a
`Decision:` trailer, one per decision. Git reads only the message's last
paragraph as trailers, so put them in the same block as any other
trailers (`Co-Authored-By`, `Signed-off-by`), with no blank line between:

```
Add AuditWriter service

Writes audit rows from the service layer.

Decision: D-001
Decision: D-002
Co-Authored-By: ...
```

`v-kb check` flags a `Decision:` line git doesn't read as a trailer. Fix
it only on commits not yet pushed, and ask before rewriting history.

Only commits that actually carry out a decision get one. Without a
project, commits get none.
