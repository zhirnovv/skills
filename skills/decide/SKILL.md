---
name: decide
description: Record a project decision in project/decisions/ with what it rests on and the options rejected, and tag the commits that carry it out. Use for "record this decision", "log that we chose X", "write that down as a decision", or to turn settled grill answers into decisions. Needs a project (project/README.md); for a change of course use v:drift.
---

# Decide

Read `../../references/kb.md` (relative to this skill's base directory)
for the format and commands.

If there's no `project/README.md`, say there's no project to record into
and stop. Offer `v:project` if the work looks big enough for one.

## One decision per note

1. Run `v-kb find` on the subject. If a decision already covers it, don't
   repeat it. If the new one changes an earlier one, that's drift: use
   `v:drift`.
2. Write it:

   ```sh
   v-kb new decision "Audit rows move to a separate database" \
     --slug audit-to-own-db --set based-on=research/prior-art-audit-logs \
     --body - <<'EOF'
   ## Decision
   ...
   ## Why
   ...
   ## Options rejected
   ...
   EOF
   ```

   - **Title**: the choice itself, as a statement. Not the topic.
   - **Slug**: three to five words a person scanning the folder would
     understand.
   - **based-on**: the research, knowledge, inbox files or earlier
     decisions it rests on. Run `v-kb index` to find their IDs. A decision
     with no basis is fine when the reason is the user's call; say so in
     Why.
   - **Why**: the reason in a few sentences, with the fact it depends on.
   - **Options rejected**: each alternative and why it lost. This is what
     stops the question being reopened later.
3. Report the ID `v-kb` printed.

When recording several (after a grill), write one note per settled
question, in the order they were settled, and list the IDs at the end.

## Commits

A commit that carries out a decision gets a `Decision: D-007` trailer,
one per line, in the message's last paragraph together with any other
trailers such as `Co-Authored-By`, with no blank line between them
(example in `kb.md`). Only commits that actually carry it out; not every
commit on the branch.
