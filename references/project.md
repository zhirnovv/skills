# Reading the project folder

A project is `project/` at the repo root (see `kb.md` beside this file).
It holds the goal, decisions, research already done and raw material in
`inbox/`. Use it to aim your work.

If `project/README.md` exists:

1. Run `v-kb index`, read `README.md`, and `v-kb find` your topic.
2. Read the notes that bear on it. Build on research already done rather
   than redoing it, and say if you found it wrong. Respect decisions made;
   if your findings undercut one, say which (`D-NNN`) and why.
3. Cite the notes you used by ID.

If there's none, carry on and don't mention it. Also run
`v-kb find <topic>` when `knowledge/` exists: it may already answer part
of the question.

Don't change existing notes. When asked to file your result, create one
research note:

```sh
v-kb new research "<what this note establishes>" --slug <slug> \
  --set based-on=<notes it builds on> \
  --set "checked=<YYYY-MM-DD> @ <short sha>" --body - <<'EOF'
<the writeup>
EOF
```

Set `checked` only for facts about existing code, to the main-branch
commit they hold at (`git merge-base HEAD <main branch>`, short form), so
it survives the project branch being rebased. Without a project, filing
starts one only if the user asks for that.
