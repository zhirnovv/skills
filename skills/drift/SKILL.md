---
name: drift
description: Record a change of course on a project: a new decision that supersedes the old one, plus a journal entry, without editing the old decision. Use for "we changed our mind about X", "record drift", "D-003 no longer holds", or when review finds the code no longer matches a recorded decision.
---

# Drift

Read `../../references/kb.md` (relative to this skill's base directory)
for the format and commands. Needs `project/README.md`; without it, say
there's nothing to record drift against.

1. **Find what changed.** `v-kb find` and `v-kb show` the decision that no
   longer holds. If none was recorded, there's no drift: record the new
   choice with `v:decide`.
2. **Write the new decision**, superseding the old one:

   ```sh
   v-kb new decision "<what we do now>" --slug <slug> \
     --set supersedes=D-003 --set based-on=<what changed our mind> --body - <<'EOF'
   ## Decision
   ## Why
   What changed since D-003, and the evidence.
   ## Options rejected
   Including keeping D-003, and why not.
   EOF
   ```

   It may supersede several decisions, or only part of one: say which part
   in Why. `based-on` is the research or inbox file that changed things;
   never the superseded decision (`supersedes` already links it). If it's
   the user's call with no note behind it, omit `based-on` and say so in
   Why.
3. **Never edit the old decision.** "Superseded by" is computed from your
   link.
4. **Journal it**: `v-kb new journal --body "Drift: D-003 → D-012. <one line why>"`.
5. **Commits**: new commits that carry out the new decision get
   `Decision: D-012`. Leave earlier commits and their trailers alone.
6. **Check the ripple.** `v-kb backlinks D-003` lists specs and decisions
   that rest on the old one. Name each and say whether it still holds;
   changing them is a separate step for the user to choose.
